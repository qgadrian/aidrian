import { coordinator, nativeName, reference } from '../aidrian/opencode/orchestration.mjs';

const astra = 'openai/gpt-6.3-astra';
const flash = 'deepseek/deepseek-flash';
const groups = {
  coordination: [coordinator],
  exploration: ['aidrian-explorer', 'aidrian-github-archaeologist', 'aidrian-design-source-explorer'],
  planning: ['aidrian-planning-agent', 'aidrian-initiative-agent'],
  architecture: ['aidrian-architect'],
  implementation: ['aidrian-backend-developer', 'aidrian-frontend-developer', 'aidrian-harness-mechanic'],
  testing: ['aidrian-e2e-runner'],
  documentation: ['aidrian-doc-updater'],
  review: ['aidrian-code-reviewer', 'aidrian-critic', 'aidrian-security-engineer'],
};
export const responsibilities = ['default', ...Object.keys(groups)];

function template(mixed) {
  const worker = mixed ? flash : astra;
  return {
    default: { model: astra, effort: 'medium' },
    coordination: { model: astra, effort: 'low' },
    architecture: { model: astra, effort: 'high' },
    review: { model: astra, effort: 'high' },
    implementation: { model: worker, effort: mixed ? 'high' : 'medium' },
    exploration: { model: worker, effort: 'low' },
    testing: { model: worker, effort: 'low' },
    documentation: { model: worker, effort: 'low' },
  };
}

export const templates = {
  openai: template(false),
  'openai-low': { default: { model: astra, effort: 'low' } },
  'openai-deepseek': template(true),
};

export function selection(state, project) {
  return state.selections?.[project] ?? state.personal ?? 'inherit';
}

export function lookup(state, name) {
  if (name === 'inherit') return;
  if (Object.hasOwn(templates, name)) return templates[name];
  if (Object.hasOwn(state.profiles ?? {}, name)) return state.profiles[name];
  throw new Error(`Unknown profile: ${name}. Select a different profile.`);
}

// Named profiles replace both project fields. Terminal pins apply later.
export function withProfile(profile, name, choices) {
  if (!choices) return profile;
  const roles = profile.roles.map(role => {
    const group = Object.keys(groups).find(key => groups[key].includes(role.id));
    const key = group && choices[group] ? group : 'default';
    const ref = reference(choices[key], key);
    if (role.sources.model === 'native') {
      // A personal effort replaced the native variant before this point. Only the model is still native.
      const expected = role.sources.effort === 'personal project' ? { ...ref, variant: role.ref.variant } : ref;
      if (nativeName(role.ref) !== nativeName(expected)) {
        return { ...role, conflict: `native ${nativeName(role.ref)} differs from ${nativeName(ref)}` };
      }
    }
    const source = `${name} / ${key}`;
    return { ...role, effort: undefined, ref, sources: { model: source, effort: source } };
  });
  const providers = [...new Set(Object.values(choices).map(choice => reference(choice, name).providerID))];
  return { ...profile, roles, providers, name };
}
