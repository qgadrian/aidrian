import { createHash } from 'node:crypto';

// Native roles remain opt-in. The coordinator is a separate primary, never a replacement for Build.
export const coordinator = 'aidrian-coordinator';
export const profileRpc = {
  id: 'aidrian.profile',
  events: {},
  methods: { inspect: { input: { type: 'object', additionalProperties: false }, output: { type: 'object' } } },
};
// Both ends must replace consent for native and later-installed packaged specialists, refuse an empty prompt, and
// route a non-coordinator root's packaged specialists from its recorded routing record.
export const profileVersion = 5;
const segment = /^[^\s\p{C}#/\\]+$/u;
const valid = value => typeof value === 'string' && segment.test(value) && value !== '.' && value !== '..';

export function reference({ model, effort }, role) {
  if (typeof model !== 'string' || !model.includes('/') || !model.split('/').every(valid)) {
    throw new Error(`${role}: expected provider/model. Set effort separately.`);
  }
  const slash = model.indexOf('/');
  const providerID = model.slice(0, slash);
  const id = model.slice(slash + 1);
  if (effort === undefined) return { providerID, id };
  if (!valid(effort)) {
    throw new Error(`${role}: invalid variant`);
  }
  return { providerID, id, variant: effort };
}

export function nativeName(ref) {
  const suffix = ref.variant && ref.variant !== 'default' ? `#${ref.variant}` : '';
  return `${ref.providerID}/${ref.id}${suffix}`;
}

export function available(ref, models, role) {
  if (!valid(ref.providerID)) throw new Error(`${role}: invalid provider`);
  reference({ model: `${ref.providerID}/${ref.id}`, effort: ref.variant }, role);
  const model = models.find(m => m.providerID === ref.providerID && m.id === ref.id);
  if (!model) throw new Error(`${role}: ${nativeName(ref)} unavailable. Check the connected provider.`);
  const choices = model.variants.map(v => v.id);
  if (ref.variant && ref.variant !== 'default' && !choices.includes(ref.variant)) {
    throw new Error(`${role}: unsupported variant ${ref.variant}. Available: ${choices.join(', ') || 'default only'}`);
  }
  return ref;
}

// Keep the gate selectors out without loading the host and shell parsers into the cockpit.
const reserved = new Set(['main', '*', 'build', 'plan', 'general', 'explore', 'compaction', 'title', 'summary',
  'aidrian', 'coordinator', 'orchestrator', ...Object.getOwnPropertyNames(Object.prototype)]);
export function reservedSpecialist(id) {
  return reserved.has(id) || id.startsWith('aidrian-');
}

// Project filename syntax only. Reserved names and catalog collisions are separate checks.
export function projectSpecialistId(id) {
  return typeof id === 'string' && /^[a-z0-9][a-z0-9-]*$/u.test(id);
}

// A profile name a session can record. It sits here, beside the other shared validators, because the row that reads a
// routing record's name and the apply that writes one have to agree on it, and they live in different modules.
export function validProfileName(name) {
  return typeof name === 'string' && /^[a-z][a-z0-9-]{0,47}$/u.test(name);
}

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function customId(id, catalog = {}) {
  const nativeOnly = typeof id === 'string' && /^[a-z][a-z0-9_-]{0,79}$/u.test(id);
  return (projectSpecialistId(id) || nativeOnly) && !reservedSpecialist(id) &&
    !Object.hasOwn(catalog, id) && !Object.hasOwn(catalog, `aidrian-${id}`);
}

// The RPC validates JSON before serialization. Omit absent fields on the wire only.
function inspectedModel(model) {
  if (!model) return { source: 'inherit' };
  const { providerID, id, variant } = model;
  return { source: 'native', ref: { providerID, id, ...(variant !== undefined && { variant }) } };
}

// OpenCode loads a role whose {file:...} prompt is missing with an empty prompt. One with no prompt field uses the host's.
const emptyPrompt = ({ system }) => typeof system === 'string' && !system.trim();
export function emptyRoles(agents, catalog) {
  return agents.filter(agent => customId(agent.id, catalog) && agent.mode === 'subagent' && !agent.hidden &&
    !agent.disabled && !agent.builtin && emptyPrompt(agent)).map(agent => agent.id);
}

// The name a rendered rule gives a permission action: the action itself where it is one this plugin can name, and
// `other` for every action it cannot, such as an MCP tool's `<server>_<tool>`, which a reader of a rendered rule must
// weigh by its own name rather than take as read. Exported so a caller that can say which action a source itself
// granted, such as the checkout comparison, need not repeat this list to find the ones it cannot name.
export const permissionAction = (action) => (/^(?:\*|read|edit|write|shell|subagent|glob|grep|webfetch|websearch|external_directory|skill|question|bash)$/u.test(action) ? action : 'other');

// Hash the entire server-side Agent.Info, including request options and ordered rules.
// Resource patterns can contain private paths or command arguments.
export function nativeRoles(agents, catalog) {
  const roles = [];
  for (const agent of agents) {
    const { id, model, permissions } = agent;
    if (!customId(id, catalog) || emptyPrompt(agent) ||
        agent.mode !== 'subagent' || agent.hidden !== false || agent.disabled || agent.builtin ||
        agents.filter(other => other.id?.toLowerCase() === id).length !== 1 ||
        !Array.isArray(permissions)) continue;
    if (model && (!safeModel(`${model.providerID}/${model.id}`) || !valid(model.providerID) ||
        (model.variant !== undefined && !/^[\w-]{1,48}$/u.test(model.variant)))) continue;
    const rules = [];
    for (const { action, resource, effect } of permissions) {
      rules.push(`${effect} ${permissionAction(action)}${resource === '*' ? '' : ' (scoped)'}`);
    }
    roles.push({ id, ...inspectedModel(model), permissions: rules.join(' → ') || 'host defaults',
      fingerprint: digest(agent) });
  }
  return roles;
}

export function nativeConsent(directory, role, choice) {
  const model = nativeName(reference(choice, role.id));
  return { ...choice, fingerprint: digest([directory, role.id, model, role.fingerprint]) };
}

// Only offer intact packaged instructions and restrictions. Never replace a native role.
export function inspectRoles(agents, catalog) {
  const roles = [];
  const conflicts = [];
  let coordinatorIssue;
  for (const agent of agents) {
    const primary = agent.id === coordinator;
    const id = primary ? 'aidrian-orchestrator' : agent.id;
    if (!Object.hasOwn(catalog, id) || agent.hidden) continue;
    const expected = catalog[id];
    const mode = primary ? 'primary' : 'subagent';
    const restricted = expected.permissions.every(rule => {
      const relevant = agent.permissions.filter(p => p.action === rule.action || p.action === '*');
      const broad = relevant.findLastIndex(p => p.resource === rule.resource);
      return broad >= 0 && relevant.slice(broad).every(p => p.effect === rule.effect);
    });
    if (agent.mode !== mode || agent.system !== expected.system || !restricted) {
      if (primary && agent.mode === mode) coordinatorIssue = restricted ? 'instructions' : 'permissions';
      conflicts.push(agent.id);
      continue;
    }
    roles.push({ id: agent.id, ...inspectedModel(agent.model) });
  }
  // Hidden and conflicting definitions are present, never candidates for later installation.
  const present = new Set(agents.map(agent => agent.id));
  const candidates = Object.keys(catalog).filter(id => specialist(id) && !present.has(id));
  return { roles, conflicts, candidates, ...(coordinatorIssue && { coordinatorIssue }), adaptiveEffort: true, adaptiveModels: true };
}

// A native model without a variant requests its own default. It must not
// accidentally acquire the team variant intended for a different model.
export function projectRoles(roles, defaults = {}, local = {}) {
  return roles.map(role => {
    const name = role.id === coordinator ? 'orchestrator' : role.id.slice('aidrian-'.length);
    const personal = local[name] ?? {};
    const team = defaults[name] ?? {};
    const native = role.ref;
    const model = personal.model ?? (native ? `${native.providerID}/${native.id}` : team.model);
    const effort = personal.effort ?? (native ? native.variant : team.effort);
    const inherited = role.id === coordinator ? 'session selection' : 'parent';
    let modelSource = model ? 'team' : inherited;
    if (personal.model) modelSource = 'personal project';
    else if (native) modelSource = 'native';
    let effortSource = model ? 'model default' : inherited;
    if (personal.effort) effortSource = 'personal project';
    else if (effort) effortSource = native ? 'native' : 'team';
    const sources = { model: modelSource, effort: effortSource };
    if (!model) return { id: role.id, ...(effort !== undefined && { effort }), sources };
    const resolved = { id: role.id, ref: reference({ model, effort }, role.id), sources };
    // Keep the installed pair for profile conflict checks across the project helper's JSON boundary.
    if (native && (personal.model || personal.effort)) resolved.nativeRef = native;
    return resolved;
  });
}

// Shared by the picker and launch. A terminal selection replaces the whole
// pair, including an explicit return to the selected model's default effort.
export function assignment(role, overrides, parent) {
  const override = overrides[role.id];
  if (override) return { ref: override, sources: { model: 'terminal', effort: 'terminal' } };
  const sources = role.sources ?? { model: role.source, effort: role.source };
  if (role.ref || !parent) return { ref: role.ref, effort: role.effort, sources };
  const ref = role.effort ? { ...parent, variant: role.effort } : parent;
  return { ref, sources };
}

export class CoordinatorError extends Error {}

function coordinatorError(issue) {
  if (issue === 'permissions') return new CoordinatorError('aidrian-coordinator permissions differ. Check the effective deny rules.');
  if (issue !== 'instructions') return new CoordinatorError('Coordinator missing or modified. Check the native profile and permissions.');
  return new CoordinatorError([
    'aidrian-coordinator instructions differ from the installed package. The role may be outdated or edited.',
    'From the matching installed aidrian package, preview instruction updates: node scripts/opencode-agent-setup.mjs sync --managed',
    'Review preserved, edited or unmanaged definitions manually.',
  ].join('\n'));
}

// How one profile turns a role into the choice the metadata records. Every guard is per role and none of them is
// coordinator-specific, so the coordinator launch and the assignments-only apply cannot resolve one profile two ways.
// `choiceFor` takes the parent model separately because only the launch has a resolved coordinator model to pass.
function resolver(profile, overrides, models) {
  const resolve = (role, parent) => {
    if (role.conflict && !overrides[role.id]) throw new Error(`${role.id}: ${role.conflict}. Select an explicit terminal override.`);
    const { ref } = assignment(role, overrides, parent);
    if (!ref) throw new Error('Select a primary model first.');
    if (profile.providers && !profile.providers.includes(ref.providerID)) {
      throw new Error(`${role.id}: ${ref.providerID} is outside profile ${profile.name}. Check project and terminal overrides.`);
    }
    return available(ref, models, role.id);
  };
  const choiceFor = parent => role => {
    const ref = resolve(role, parent);
    const choice = { model: `${ref.providerID}/${ref.id}`, ...(ref.variant && ref.variant !== 'default' && { effort: ref.variant }) };
    reference(choice, role.id);
    return choice;
  };
  return { resolve, choiceFor };
}

// Routing only: the per-role choices a profile assigns to the specialists a root spawns, for the record an
// assignments-only apply writes. It skips the coordinator role and needs no coordinator model, which routing never
// uses, so a profile whose inspected roles hold no coordinator still resolves here. `parent` is the open session's
// own model: under a named profile every role carries its own reference, so it is a fallback no role reaches, and a
// role with no override, no `ref` and no `effort` is skipped and inherits natively at dispatch.
// A named profile from `active()` therefore always yields at least one entry: `withProfile` (profiles.mjs) gives every
// inspected role a `ref`, from the profile's own `default` where no responsibility group matches, so the empty result
// this returns for no role at all is not a state the cockpit's apply can reach with a named profile.
export function routingChoices(profile, overrides, models, parent) {
  const children = profile.roles.filter(role => role.id !== coordinator);
  if (!children.length) throw new Error('Install at least one matching specialist role.');
  const choiceFor = resolver(profile, overrides, models).choiceFor(parent);
  const choices = {};
  for (const role of children) {
    if (!overrides[role.id] && !role.ref && !role.effort) continue;
    choices[role.id] = choiceFor(role);
  }
  return choices;
}

export function launchPlan(profile, overrides, models, selected) {
  const primary = profile.roles.find(role => role.id === coordinator);
  if (!primary) throw coordinatorError(profile.coordinatorIssue);
  const children = profile.roles.filter(role => role !== primary);
  if (!children.length) throw new Error('Install at least one matching specialist role.');
  const { resolve, choiceFor: forParent } = resolver(profile, overrides, models);
  const model = resolve(primary, selected);
  const choiceFor = forParent(model);
  const aidrianModels = {};
  for (const role of children) {
    if (!overrides[role.id] && !role.ref && !role.effort) continue;
    aidrianModels[role.id] = choiceFor(role);
  }
  const metadata = { aidrianModels };
  if (profile.name) {
    metadata.coordinatorProfile = profile.name;
    const aidrianFutureModels = {};
    for (const role of profile.futureRoles ?? []) {
      try {
        aidrianFutureModels[role.id] = choiceFor(role);
      } catch {
        // An unavailable optional assignment cannot block the installed roles.
      }
    }
    if (Object.keys(aidrianFutureModels).length) Object.assign(metadata, { aidrianFutureModels });
  }
  return { agent: coordinator, model, metadata };
}

const efforts = ['low', 'medium', 'high'];
const specialist = id => typeof id === 'string' && /^aidrian-[a-z][a-z0-9-]{0,79}$/u.test(id) && id !== coordinator;
const safeModel = model => typeof model === 'string' && model.length <= 256 &&
  /^[a-zA-Z0-9][a-zA-Z0-9._-]*(?:\/[a-zA-Z0-9][a-zA-Z0-9._:-]*)+$/u.test(model);

// Inspect the roles before profile defaults are filled in: even an effort-only project pin wins.
export function adaptiveEfforts(raw, overrides, models, { coordinatorProfile, aidrianModels }) {
  if (raw.adaptiveEffort !== true) throw new Error('Update the Aidrian server plugin before using adaptive effort.');
  if (!coordinatorProfile) throw new Error('Select a named profile for adaptive effort.');
  const allowed = {};
  for (const { id, ref, effort } of raw.roles) {
    if (!specialist(id) || ref || effort || Object.hasOwn(overrides, id)) continue;
    const choice = aidrianModels[id];
    if (!safeModel(choice?.model) || !efforts.includes(choice.effort)) continue;
    const resolved = reference(choice, id);
    const model = models.find(m => m.providerID === resolved.providerID && m.id === resolved.id);
    const variants = efforts.filter(value => model?.variants.some(v => v.id === value));
    if (variants.length > 1 && variants.includes(choice.effort)) allowed[id] = variants;
  }
  if (!Object.keys(allowed).length) throw new Error('No unpinned specialist has multiple supported effort levels.');
  return allowed;
}

export function eligibleRoles(raw, overrides) {
  return raw.roles.filter(({ id, ref, effort }) => specialist(id) && !ref && !effort && !Object.hasOwn(overrides, id));
}

export function eligibleModel(profile, { aidrianModels }, id, ref) {
  const model = `${ref.providerID}/${ref.id}`;
  return profile.providers.includes(ref.providerID) && safeModel(model) && model !== aidrianModels[id].model;
}

export function alternative(raw, overrides, profile, models, metadata, id, ref) {
  if (raw.adaptiveModels !== true) throw new Error('Update the Aidrian server plugin for model alternatives.');
  if (!metadata.coordinatorProfile || !eligibleRoles(raw, overrides).some(role => role.id === id)) {
    throw new Error('Choose an unpinned specialist in a named profile.');
  }
  if (!profile.providers.includes(ref.providerID)) throw new Error('Provider outside the selected profile.');
  available(ref, models, id);
  const model = `${ref.providerID}/${ref.id}`;
  const { aidrianModels } = metadata;
  if (model === aidrianModels[id].model) throw new Error('Choose a different model or use adaptive effort.');
  if (!safeModel(model) || (ref.variant && !/^[a-zA-Z0-9_-]{1,48}$/u.test(ref.variant))) {
    throw new Error('Unsupported alternative model or variant identifier.');
  }
  return nativeName(ref);
}

function permittedModels({ modelAlternatives, aidrianEfforts: allowed, aidrianModels }, id) {
  if (modelAlternatives && allowed) return [];
  const alternate = modelAlternatives?.[id];
  if (specialist(id) && typeof alternate === 'string' && aidrianModels?.[id]) {
    const [model, variant, ...extra] = alternate.split('#');
    if (model !== aidrianModels[id].model && !extra.length && safeModel(model) &&
        (variant === undefined || /^[a-zA-Z0-9_-]{1,48}$/u.test(variant))) {
      return [alternate];
    }
  }
  if (!specialist(id) || !allowed || !Object.hasOwn(allowed, id)) return [];
  const variants = allowed[id];
  const choice = aidrianModels?.[id];
  if (!safeModel(choice?.model) || !Array.isArray(variants) || variants.length < 2 || variants.length > efforts.length ||
      new Set(variants).size !== variants.length ||
      !variants.includes(choice.effort) || !variants.every(value => efforts.includes(value))) return [];
  return variants.map(value => `${choice.model}#${value}`);
}

export function effortGuidance(session) {
  const metadata = session?.metadata;
  if (session?.agent !== coordinator || session.parentID || !metadata?.coordinatorProfile) return '';
  const rows = [];
  const { modelAlternatives, aidrianEfforts } = metadata;
  for (const id of Object.keys(modelAlternatives ?? aidrianEfforts ?? {})) {
    const choices = permittedModels(metadata, id);
    if (choices.length) rows.push(`${id}: ${choices.join(', ')}`);
  }
  if (!rows.length) return '';
  return [
    'For this session only, the Human authorized these subagent.model choices for fresh direct dispatches.',
    metadata.modelAlternatives
      ? 'Omit model for the profile default. Choose a listed alternative only for complex work or a substantive unresolved failure. Never retry automatically.'
      : 'Omit model for the profile default. When permitted, choose low for routine work, medium for standard work or high for complex work.',
    ...rows,
  ].join('\n');
}

async function laterModel(context, catalog, id, choice) {
  const model = nativeName(reference(choice, id));
  const { data } = await context.agent.list({});
  if (!Array.isArray(data)) throw new Error(`Cannot verify availability of ${id}.`);
  const matches = data.filter(agent => agent.id === id);
  const role = inspectRoles(matches, catalog).roles[0];
  if (matches.length !== 1 || !role || (role.ref && nativeName(role.ref) !== model)) {
    throw new Error(`${id} is missing, hidden, modified or has a conflicting native model. Check its packaged definition before dispatch.`);
  }
  return model;
}

async function confirmedNative(context, catalog, session, id) {
  const { aidrianNativeModels: choices } = session.metadata;
  const directory = context.location?.directory;
  if (session.fork) throw new Error('Named profiles cannot authorize native specialists on forks. Start a new orchestrator session.');
  if (!directory || session.location?.directory !== directory || !Object.hasOwn(choices ?? {}, id)) return;
  const choice = choices[id];
  const { data } = await context.agent.list({});
  if (emptyRoles(data, catalog).includes(id)) {
    throw new Error(`${id} has an empty prompt. Check its system text or {file:...} path in the OpenCode config.`);
  }
  const role = nativeRoles(data, catalog).find(role => role.id === id);
  if (!role || nativeConsent(directory, role, choice).fingerprint !== choice.fingerprint) return;
  const model = nativeName(reference(choice, id));
  if (!role.ref || nativeName(role.ref) === model) return model;
}

// A linked checkout cannot inherit location-bound consent for a native role.
// Compare the entire live packaged role, including ordered permission rules.
async function linkedAuthor(context, catalog, root, child, input, inspectLinked) {
  const { agent: id, projectID, model } = child;
  const from = root.location.directory;
  const to = child.location?.directory;
  if (!inspectLinked || !to || !projectID || projectID !== root.projectID || projectID === 'global' ||
      context.location.workspaceID || !specialist(id) || !Object.hasOwn(catalog, id) ||
      input.agent !== id || input.model !== undefined || !model ||
      [root, child].some(s => s.fork || s.revert || s.time?.archived != null || s.location.workspaceID ||
        s.subpath || s.permissions?.length)) return false;
  const { aidrianModels: chosen } = root.metadata;
  const { aidrianModels: theirs, coordinatorProfile } = child.metadata ?? {};
  const choice = chosen?.[id];
  if (!choice || root.metadata.coordinatorProfile !== coordinatorProfile ||
      digest(choice) !== digest(theirs?.[id]) ||
      nativeName(model) !== nativeName(reference(choice, id))) return false;
  if (!inspectLinked(from, to)) return false;
  const target = await context.agent.list({ location: { directory: to } });
  if (target?.location?.directory !== to || target.location.workspaceID) return false;
  const source = await context.agent.list({});
  if (source.location?.directory !== from || source.location.workspaceID) return false;
  const matching = list => list.data.filter(a => a.id.toLowerCase() === id);
  const a = matching(source);
  const b = matching(target);
  if (a.length !== 1 || b.length !== 1 || a[0].disabled || a[0].hidden !== false ||
      !Array.isArray(a[0].permissions) || digest(a[0]) !== digest(b[0])) return false;
  const [role] = inspectRoles(a, catalog).roles;
  if (!role || (role.ref && nativeName(role.ref) !== nativeName(model))) return false;
  const [current, author] = await Promise.all([root, child].map(s => context.session.get({ sessionID: s.id })));
  return digest(current) === digest(root) && digest(author) === digest(child) && inspectLinked(from, to);
}

async function checkResume(context, catalog, session, { sessionID, input }, inspectLinked) {
  const child = await context.session.get({ sessionID: input.sessionID });
  const id = child?.agent;
  if (!input.sessionID || child?.id !== input.sessionID || child.parentID !== sessionID ||
      !context.location?.directory ||
      session.location?.directory !== context.location.directory || child.fork ||
      !id || (input.agent !== undefined && input.agent !== id)) {
    throw new Error('Cannot verify the original direct child for this correction.');
  }
  if (child.location?.directory !== context.location.directory) {
    if (session.id !== sessionID || !await linkedAuthor(context, catalog, session, child, input, inspectLinked)) {
      throw new Error('Cannot verify the original direct child in a linked worktree. Check checkout, profile and role identity.');
    }
    return;
  }
  if (specialist(id) && Object.hasOwn(catalog, id)) return;
  const model = await confirmedNative(context, catalog, session, id);
  if (!model) throw new Error(`Cannot resume ${id}: missing or changed native profile choice.`);
  if (input.model !== undefined && input.model !== model) throw new Error('Model differs from the confirmed profile.');
}

export class OutsideProfile extends Error {}

// The one read of a per-role choice map: a listed role's model name, and nothing for an absent or malformed entry.
// Missing or malformed optional session data leaves native dispatch intact.
function choiceModel(choices, id) {
  try {
    if (!choices || !Object.hasOwn(choices, id)) return undefined;
    return nativeName(reference(choices[id], id));
  } catch {
    return undefined;
  }
}

// Routing only, on a root that confirmed no restriction: set a listed packaged specialist's model and refuse nothing.
// The catalog-bound gate binds which agent IDs a record may route, never which model values it may carry or who wrote
// it: a key naming anything but a packaged catalog specialist is inert whoever wrote it, while a key naming one is
// routed on the shape check in `reference` alone, with no availability, provider-allowlist or consent check behind it.
// What such a record can and cannot reach is stated in full in docs/providers/opencode.md#named-model-profiles.
function routeFromRecord(event, catalog, record) {
  const input = event.input;
  if (input.sessionID !== undefined || input.model !== undefined) return;
  if (!specialist(input.agent) || !Object.hasOwn(catalog, input.agent)) return;
  const model = choiceModel(record?.models, input.agent);
  if (model) event.input = { ...input, model };
}

// A fresh direct dispatch from an explicitly configured coordinator receives its frozen choices. A dispatch whose
// caller and root are both another primary is routed from the root's recorded routing record instead.
export async function applyChoices(context, event, catalog = {}, inspectLinked) {
  if (event?.tool !== 'subagent') return;
  const fromCoordinator = event.agent === coordinator;
  const input = event.input;
  const resume = input?.sessionID !== undefined;
  if (resume && !event.sessionID) return;
  if (!resume && (typeof input?.agent !== 'string' || !input.agent)) return;
  let session;
  try {
    session = await context.session.get({ sessionID: event.sessionID });
  } catch {
    // An unreadable event is not a denied call. A known custom target needs session authorization.
  }
  if (!session) {
    if (resume) return;
    if (fromCoordinator && typeof event.sessionID === 'string' && event.sessionID && customId(input.agent, catalog)) {
      throw new Error('Cannot verify session authorization for this native specialist.');
    }
    return;
  }
  // A nested call inside a specialist's own child session is excluded whatever the two agent tests say, and the
  // calling agent and the root's agent then choose the branch together: only a matched pair reaches one.
  if (session.parentID || (session.agent === coordinator) !== fromCoordinator) return;
  if (!fromCoordinator) {
    const { aidrianRouting: record } = session.metadata ?? {};
    routeFromRecord(event, catalog, record);
    return;
  }
  if (resume) {
    if (session.metadata?.coordinatorProfile) await checkResume(context, catalog, session, event, inspectLinked);
    return;
  }
  if (session.metadata?.coordinatorProfile) {
    const { aidrianModels, aidrianFutureModels: future } = session.metadata;
    let model;
    if (!specialist(input.agent)) {
      model = await confirmedNative(context, catalog, session, input.agent);
      if (!model) throw new OutsideProfile(`Dispatch blocked: missing role ${input.agent} is not authorized by this profile (installation unknown). Check OpenCode's agent list and preview Optional native specialists while idle. Select unchanged project roles explicitly and reapply or use native inheritance.`);
    } else {
      if (!aidrianModels || typeof aidrianModels !== 'object' || Array.isArray(aidrianModels) || !Object.keys(aidrianModels).length) return;
      try {
        for (const [id, choice] of Object.entries(aidrianModels)) {
          const name = nativeName(reference(choice, id));
          if (id === input.agent) model = name;
        }
      } catch {
        return;
      }
      if (!model && future && Object.hasOwn(future, input.agent)) {
        model = await laterModel(context, catalog, input.agent, future[input.agent]);
      }
    }
    if (!model) throw new OutsideProfile(`Specialist outside the confirmed profile: missing role ${input.agent}. Enable the matching role, then preview and reapply while idle.`);
    if (input.model !== undefined && input.model !== model) {
      if (specialist(input.agent) && Object.hasOwn(aidrianModels, input.agent) && permittedModels(session.metadata, input.agent).includes(input.model)) return;
      throw new Error('Model differs from the confirmed profile.');
    }
    event.input = { ...input, model };
    return;
  }
  if (input.model !== undefined || !/^aidrian-[a-z][a-z-]+$/u.test(input.agent)) return;
  const { aidrianModels: choices } = session.metadata ?? {};
  const model = choiceModel(choices, input.agent);
  if (model) event.input = { ...input, model };
}
