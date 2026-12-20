// Native roles remain opt-in. The coordinator is a separate primary, never a replacement for Build.
export const coordinator = 'aidrian-coordinator';
export const profileRpc = {
  id: 'aidrian.profile',
  events: {},
  methods: { inspect: { input: { type: 'object', additionalProperties: false }, output: { type: 'object' } } },
};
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

// Only offer intact packaged instructions and restrictions. Never replace a native role.
export function inspectRoles(agents, catalog) {
  const roles = [];
  const conflicts = [];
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
      conflicts.push(agent.id);
      continue;
    }
    const ref = agent.model;
    roles.push({ id: agent.id, source: ref ? 'native' : 'inherit', ...(ref && { ref }) });
  }
  return { roles, conflicts };
}

export function projectRoles(roles, defaults = {}, local = {}) {
  return roles.map(role => {
    const name = role.id === coordinator ? 'orchestrator' : role.id.slice('aidrian-'.length);
    const choice = defaults[name];
    if (!choice || (role.ref && !local[name])) return role;
    const native = role.ref && `${role.ref.providerID}/${role.ref.id}`;
    const model = local[name]?.model ?? native ?? choice.model;
    const effort = local[name]?.effort ?? (native ? role.ref.variant : choice.effort);
    const source = local[name] ? 'personal project' : 'team';
    if (!model) return { id: role.id, effort, source };
    return { id: role.id, ref: reference({ model, effort }, role.id), source };
  });
}

export function launchPlan(profile, overrides, models, selected) {
  const primary = profile.roles.find(role => role.id === coordinator);
  if (!primary) throw new Error('Coordinator missing or modified. Check the native profile and permissions.');
  const children = profile.roles.filter(role => role !== primary);
  if (!children.length) throw new Error('Install at least one matching specialist role.');
  const resolve = (role, parent) => {
    const chosen = overrides[role.id] ?? role.ref;
    if (!chosen && role.effort) return available({ ...parent, variant: role.effort }, models, role.id);
    if (!chosen) return undefined;
    return available(chosen, models, role.id);
  };
  const model = resolve(primary, selected) ?? available(selected, models, coordinator);
  const aidrianModels = {};
  for (const role of children) {
    const ref = resolve(role, model);
    if (!ref) continue;
    const choice = { model: `${ref.providerID}/${ref.id}`, ...(ref.variant && ref.variant !== 'default' && { effort: ref.variant }) };
    reference(choice, role.id);
    aidrianModels[role.id] = choice;
  }
  return { agent: coordinator, model, metadata: { aidrianModels } };
}

// Only a fresh direct dispatch from an explicitly configured coordinator receives its frozen choices.
export async function applyChoices(context, event) {
  if (event.tool !== 'subagent' || event.agent !== coordinator) return;
  const input = event.input;
  if (input?.model !== undefined || input?.sessionID !== undefined || !/^aidrian-[a-z][a-z-]+$/u.test(input?.agent)) return;
  try {
    const session = await context.session.get({ sessionID: event.sessionID });
    if (!session || session.parentID || session.agent !== coordinator) return;
    const { aidrianModels: choices } = session.metadata ?? {};
    if (!choices || !Object.hasOwn(choices, input.agent)) return;
    const model = nativeName(reference(choices[input.agent], input.agent));
    event.input = { ...input, model };
  } catch {
    // Missing or malformed optional session data leaves native dispatch intact.
  }
}
