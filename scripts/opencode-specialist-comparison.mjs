import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { parse } from 'yaml';
import { readCatalog } from '../plugins/aidrian/opencode/agents.mjs';
import { nativeRoles, projectSpecialistId } from '../plugins/aidrian/opencode/orchestration.mjs';
import { capabilities, sources, specialist, unlinkedText } from './opencode-specialist-source.mjs';

const digest = text => createHash('sha256').update(text).digest('hex');
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fields = ['description', 'mode', 'system', 'permissions', 'hidden', 'disabled'];

function config(project) {
  const text = unlinkedText(join(project, 'opencode.json'), 'config');
  if (text.includes('\uFFFD')) throw new Error();
  const { agents } = JSON.parse(text);
  // JSON.parse checks syntax but drops duplicate keys. Check decoded keys before using the result.
  parse(text, { schema: 'json', logLevel: 'error' });
  if (!record(agents)) throw new Error();
  return agents;
}

function rule(value) {
  if (!record(value) || Object.keys(value).length !== 3) return false;
  const { action, effect, resource } = value;
  return typeof action === 'string' && ['allow', 'ask', 'deny'].includes(effect) &&
    typeof resource === 'string' && resource.trim().length > 0;
}

function compare(folder, agents, catalog, id) {
  const { definition, warnings, text, meta, skills, mapped } = specialist(folder, id);
  const problems = warnings.filter(message => message !== 'no skill preload');
  if (problems.length) return problems.join('; ');
  const { requested, excluded, unsupported } = capabilities(meta);
  if (unsupported.length) return `unsupported tools: ${unsupported.join(', ')}`;
  if (text.includes('\uFFFD') || !requested.length || mapped.length !== skills.length ||
      new Set([...requested, ...excluded]).size !== requested.length + excluded.length) return 'invalid source or conflicting declarations';
  if ([...folder.files].filter(name => name.toLowerCase() === `${id}.md`).length !== 1) return 'ambiguous source';
  const entry = agents[id];
  if (!Object.hasOwn(agents, id) || !record(entry) ||
      Object.keys(agents).filter(key => key.toLowerCase() === id).length !== 1) return 'missing or ambiguous native entry';
  // Scan decoded keys and values, including nested rule resources, without loading host config.
  const serialized = JSON.stringify(entry);
  if (/\{(?:env|file):/i.test(serialized)) return 'dynamic substitutions are unsupported';
  if (Object.keys(entry).some(key => !fields.includes(key))) return 'unsupported native field';
  const { hidden = false, disabled = false, mode, permissions, system } = entry;
  if (hidden !== false || disabled !== false || mode !== 'subagent') return 'expected visible enabled subagent';
  if (entry.description !== definition.description || typeof system !== 'string' ||
      system.replaceAll('\r\n', '\n') !== definition.system) return 'description or system mismatch';
  if (!Array.isArray(permissions) || !permissions.length || !permissions.every(rule)) return 'invalid permissions';
  // Use the profile's ID and catalog checks and its redacted rendering, not its consent fingerprint.
  const [role] = nativeRoles([{ id, hidden, mode, permissions }], catalog);
  if (!role) return 'ineligible or packaged ID';
  if (role.permissions.includes('other')) return 'unsupported permission action';
  return { id, source: digest(text), native: digest(serialized), requested, excluded,
    skills, mapped, permissions: role.permissions };
}

function main(project, ...ids) {
  if (!ids.length || new Set(ids).size !== ids.length || !ids.every(projectSpecialistId)) {
    return 'Specify a trusted project and distinct project agent IDs.';
  }
  let folder, agents, catalog;
  try {
    folder = sources(project);
    agents = config(project);
    catalog = readCatalog();
  } catch {
    return `${ids.join(', ')}: check source directory, catalog and unlinked strict opencode.json (no duplicate keys)`;
  }
  const reports = [];
  for (const id of ids) {
    try {
      const report = compare(folder, agents, catalog, id);
      if (typeof report === 'string') return `${id}: ${report}`;
      reports.push(report);
    } catch {
      return `${id}: invalid, reserved or missing source; check name, tools, skills and permissionMode`;
    }
  }
  return { result: 'Structural match only; permission and skill review required', reports };
}

export function compareProject(project, ...ids) {
  const result = main(project, ...ids);
  if (typeof result === 'string') return { status: 1, stdout: '', stderr: `${result}\n` };
  return { status: 0, stdout: `${JSON.stringify(result, null, 2)}\n`, stderr: '' };
}
