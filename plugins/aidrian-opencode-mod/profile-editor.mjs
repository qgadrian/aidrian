import { isDeepStrictEqual } from 'node:util';
import { available, nativeName, reference } from '../aidrian/opencode/orchestration.mjs';
import { lookup, responsibilities, templates } from './profiles.mjs';

const option = (title, value, footer) => ({ title, value, footer });
const copy = value => JSON.parse(JSON.stringify(value));
const reserved = ['inherit', 'clear-project', 'clear-personal', 'manage', 'constructor', 'prototype'];

function checkName(state, name, original) {
  if (!/^[a-z][a-z0-9-]{0,47}$/u.test(name) || reserved.includes(name)) {
    throw new Error('Use an unreserved name of up to 48 lowercase letters, digits or hyphens, starting with a letter.');
  }
  if (Object.hasOwn(templates, name) || (name !== original && Object.hasOwn(state.profiles ?? {}, name))) {
    throw new Error('A profile with that name already exists.');
  }
}

// Without a scope the returned function only checks that the previewed profile is unchanged.
export function previewSelection(state, name, project) {
  const before = name === 'inherit' ? undefined : copy(lookup(state, name));
  return (current, scope) => {
    if (before && !isDeepStrictEqual(copy(lookup(current, name)), before)) {
      throw new Error('This profile changed. Preview its assignments again.');
    }
    if (scope === 'personal') current.personal = name;
    if (scope === 'project') {
      current.selections ??= {};
      current.selections[project] = name;
    }
  };
}

// Recheck the live store in the mutation so a stale dialog cannot silently
// replace edits from another terminal. Never mutate the shipped templates.
export function saveProfile(state, { original, before, name, draft }, models) {
  if (original && (!Object.hasOwn(state.profiles ?? {}, original) ||
      !isDeepStrictEqual(copy(state.profiles[original]), before))) {
    throw new Error('This profile changed in another terminal. Reopen the editor.');
  }
  if (draft) {
    checkName(state, name, original);
    if (!draft.default) throw new Error('Select a default model first.');
    for (const [group, choice] of Object.entries(draft)) {
      if (!responsibilities.includes(group)) throw new Error(`Unknown responsibility: ${group}`);
      available(reference(choice, group), models, group);
    }
    state.profiles ??= {};
    state.profiles[name] = copy(draft);
  }
  if (!original || original === name) return;
  delete state.profiles[original];
  if (state.personal === original) {
    if (draft) state.personal = name;
    else delete state.personal;
  }
  // A deleted profile returns each selection to the layer it replaced, as clearing a default does:
  // a project selection to the personal default, and to native inheritance only when there is none.
  for (const [id, selected] of Object.entries(state.selections ?? {})) {
    if (selected !== original) continue;
    if (draft) state.selections[id] = name;
    else delete state.selections[id];
  }
}

async function promptName(dialog, state, original, value = '') {
  const input = await dialog.prompt({ title: 'Profile name', value });
  if (input == null) return;
  const name = input.trim();
  checkName(state, name, original);
  return name;
}

export async function editProfiles(dialog, state, update, models, chooseModel, refreshModels) {
  const custom = Object.keys(state.profiles ?? {});
  const source = await dialog.select({ title: 'Manage model profiles', options: [
    option('Create profile', ':new'),
    ...Object.keys(templates).map(name => option(`Duplicate ${name}`, name)),
    ...custom.map(name => option(name, name, 'Personal')),
  ] });
  if (!source) return;
  let original;
  if (custom.includes(source)) {
    const action = await dialog.select({ title: source, options: [
      option('Edit or rename', 'edit'), option('Duplicate', 'duplicate'), option('Delete', 'delete'),
    ] });
    if (!action) return;
    if (action === 'delete') {
      const before = copy(lookup(state, source));
      const ok = await dialog.confirm({ title: `Delete ${source}?`,
        message: `Projects using this profile will return to ${state.personal && state.personal !== source
          ? `the personal default, ${state.personal}` : 'native inheritance'}. Existing sessions keep their assignments.` });
      // Only an explicit confirmation deletes, as every other consent on this surface requires.
      if (ok === true) await update(s => saveProfile(s, { original: source, before }, models));
      return;
    }
    if (action === 'edit') original = source;
  }
  const before = source === ':new' ? {} : copy(lookup(state, source));
  const draft = copy(before);
  let name = original ?? await promptName(dialog, state);
  if (!name) return;
  while (true) {
    const selected = await dialog.select({ title: `Edit ${name}`, options: [
      ...responsibilities.map(group => ({
        category: 'Models', value: group,
        title: group === 'default' ? 'Fallback model' : group === 'coordination' ? 'Orchestrator' : group,
        footer: draft[group] ? nativeName(reference(draft[group], group)) : group === 'default' ? 'Required' : 'Use fallback',
      })),
      { category: 'Actions', title: 'Rename', value: ':rename' },
      { category: 'Actions', title: 'Save profile', value: ':save' },
      { category: 'Actions', title: 'Cancel', value: ':cancel' },
    ] });
    if (!selected || selected === ':cancel') return;
    try {
      if (selected === ':rename') name = await promptName(dialog, state, original, name) ?? name;
      else if (selected === ':save') {
        models = await refreshModels();
        await update(s => saveProfile(s, { original, before, name, draft }, models));
        return name;
      } else {
        const ref = await chooseModel(dialog, models);
        if (ref === 'inherit') delete draft[selected];
        else if (ref) draft[selected] = { model: `${ref.providerID}/${ref.id}`, ...(ref.variant && { effort: ref.variant }) };
      }
    } catch (error) {
      await dialog.alert({ title: 'Profile not saved', message: error.message });
    }
  }
}
