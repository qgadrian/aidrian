import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { DEFINITION_CAP, PROJECT_AGENTS, readDefinition } from '../plugins/aidrian/lib/hosts/claude-code-agents.mjs';
import { projectSkillId } from '../plugins/aidrian/opencode/install.mjs';
import { openCodeFields, parseAgentSource } from './build.mjs';

const builtins = new Set(['build', 'plan', 'general', 'explore', 'compaction', 'title', 'summary']);
const actions = new Map([
  ['Read', 'read'], ['Glob', 'glob'], ['Grep', 'grep'], ['Skill', 'skill'],
  ['AskUserQuestion', 'question'], ['WebFetch', 'webfetch'], ['WebSearch', 'websearch'],
  ['Edit', 'edit'], ['Write', 'edit'], ['Bash', 'shell'], ['Agent', 'subagent'],
]);

function tools(value) {
  const list = typeof value === 'string' ? value.split(',').map(item => item.trim()) : value;
  if (!Array.isArray(list) || !list.every(item => typeof item === 'string' && /^[\w-]+$/.test(item))) {
    throw new Error('Expected plain tool names; scoped or wildcard rules require manual review.');
  }
  return list;
}

function restrictions(meta, warnings, skills) {
  const excluded = tools(meta.disallowedTools === undefined ? [] : meta.disallowedTools);
  if (meta.tools === undefined) warnings.push('inherited tools narrowed to local discovery');
  const requested = tools(meta.tools === undefined ? ['Read', 'Glob', 'Grep'] : meta.tools);
  const selected = new Set(requested.filter(tool => !excluded.includes(tool)));
  const writable = selected.has('Write') && selected.has('Edit');
  const permitted = new Set();
  for (const tool of selected) {
    const action = actions.get(tool);
    if (!action || (!writable && ['edit', 'shell', 'subagent'].includes(action))) {
      warnings.push(`not mapped: ${tool} (dependent checks unresolved)`);
      continue;
    }
    permitted.add(action);
  }
  const permissions = [{ action: '*', resource: '*', effect: 'deny' }];
  for (const action of permitted) permissions.push({ action, resource: '*', effect: 'ask' });
  if (excluded.includes('Skill')) {
    if (skills.size) warnings.push('Skill excluded; declared skills unresolved');
  } else if (!permitted.has('skill')) {
    for (const resource of skills) permissions.push({ action: 'skill', resource, effect: 'ask' });
  }
  return permissions;
}

function sources(project) {
  let directory = realpathSync(project);
  // readDefinition normally follows links. Reject linked ancestors before listing any children.
  for (const part of PROJECT_AGENTS.split('/')) {
    directory = join(directory, part);
    if (!lstatSync(directory).isDirectory()) throw new Error(`Expected an unlinked directory: ${directory}`);
  }
  return { directory, files: new Set(readdirSync(directory)) };
}

function declaredSkills(skills, id, warnings) {
  if (!Array.isArray(skills) || !skills.every(skill => typeof skill === 'string' && /^[\w:-]+$/.test(skill))) {
    throw new Error(`${id}: expected a list of skill IDs`);
  }
  const mapped = new Set();
  for (const skill of skills) {
    const resource = projectSkillId(skill);
    if (resource) mapped.add(resource);
    else warnings.push(`unresolved skill: ${skill}`);
  }
  return mapped;
}

function specialist({ directory, files }, id) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id) || builtins.has(id) || id.startsWith('aidrian-')) {
    throw new Error(`Invalid or reserved project agent ID: ${id}`);
  }
  const filename = `${id}.md`;
  if (!files.has(filename)) throw new Error(`${id}: missing ${filename}`);
  const file = join(directory, filename);
  const entry = lstatSync(file);
  if (!entry.isFile() || entry.nlink !== 1) throw new Error(`${id}: expected an unlinked regular file`);
  const source = readDefinition(file);
  if (source?.bytes !== entry.size) throw new Error(`${id}: unreadable, changed or larger than ${DEFINITION_CAP} bytes`);
  const { meta, body } = parseAgentSource(source.text.replaceAll('\r\n', '\n'), id);
  const { name, description, permissionMode = 'default', skills = [] } = meta;
  if (name !== id || typeof description !== 'string' || !description.trim() || !body) {
    throw new Error(`${id}: expected matching name, description and instructions`);
  }
  if (permissionMode !== 'default') throw new Error(`${id}: unsupported permissionMode`);
  const known = ['name', 'description', 'tools', 'disallowedTools', 'permissionMode', 'skills'];
  const warnings = Object.keys(meta).filter(key => !known.includes(key)).map(key => `ignored: ${key}`);
  const mapped = declaredSkills(skills, id, warnings);
  const permissions = restrictions(meta, warnings, mapped);
  const instructions = ['Report unavailable skills and unsupported checks as unresolved.'];
  if (skills.length) {
    warnings.push('no skill preload');
    if (mapped.size && permissions.some(rule => rule.action === 'skill')) {
      instructions.push(`Load these skills by ID before starting: ${[...mapped].join(', ')}.`);
    }
    instructions.push(`Source skills (not preloaded): ${skills.join(', ')}.`);
  }
  const system = `${instructions.join('\n')}\n\n${body}`;
  if (warnings.length) console.error(`${id}: ${warnings.join('; ')}`);
  return { ...openCodeFields({ file, meta: { description } }, { permissions }), system };
}

try {
  const [project, ...ids] = process.argv.slice(2);
  if (!ids.length || new Set(ids).size !== ids.length) throw new Error('Specify a project and distinct agent IDs.');
  const folder = sources(project);
  const agents = Object.fromEntries(ids.map(id => [id, specialist(folder, id)]));
  console.error('Review permissions before installation: agent ask rules can override global denials.');
  console.log(JSON.stringify({ agents }, null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
