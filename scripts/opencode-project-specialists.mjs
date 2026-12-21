import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { openCodeFields, parseAgentSource } from './build.mjs';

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

function restrictions(meta, warnings) {
  const excluded = tools(meta.disallowedTools === undefined ? [] : meta.disallowedTools);
  if (meta.tools === undefined) warnings.push('inherited tools narrowed to local discovery');
  const requested = tools(meta.tools === undefined ? ['Read', 'Glob', 'Grep'] : meta.tools);
  const selected = new Set(requested.filter(tool => !excluded.includes(tool)));
  const writable = selected.has('Write') && selected.has('Edit');
  const permitted = new Set();
  for (const tool of selected) {
    const action = actions.get(tool);
    if (!action || (!writable && ['edit', 'shell', 'subagent'].includes(action))) {
      warnings.push(`not mapped: ${tool}`);
      continue;
    }
    permitted.add(action);
  }
  const permissions = [{ action: '*', resource: '*', effect: 'deny' }];
  for (const action of permitted) permissions.push({ action, resource: '*', effect: 'ask' });
  return permissions;
}

function specialist(project, id) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw new Error('Expected a project agent ID.');
  const file = join(project, '.claude', 'agents', `${id}.md`);
  if (!lstatSync(file).isFile()) throw new Error(`${id}: expected a regular file`);
  const text = readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
  const { meta, body } = parseAgentSource(text, id);
  const { name, description, permissionMode = 'default', skills = [] } = meta;
  if (name !== id || typeof description !== 'string' || !description.trim() || !body) {
    throw new Error(`${id}: expected matching name, description and instructions`);
  }
  if (permissionMode !== 'default') throw new Error(`${id}: unsupported permissionMode`);
  const known = ['name', 'description', 'tools', 'disallowedTools', 'permissionMode', 'skills'];
  const warnings = Object.keys(meta).filter(key => !known.includes(key)).map(key => `ignored: ${key}`);
  const permissions = restrictions(meta, warnings);
  let system = body;
  if (!Array.isArray(skills) || !skills.every(skill => typeof skill === 'string' && /^[\w:-]+$/.test(skill))) {
    throw new Error(`${id}: expected a list of skill IDs`);
  }
  if (skills.length) {
    warnings.push('no skill preload');
    system = `Source skills (not preloaded): ${skills.join(', ')}.\n\n${body}`;
  }
  if (warnings.length) console.error(`${id}: ${warnings.join('; ')}`);
  return { ...openCodeFields({ file, meta: { description } }, { permissions }), system };
}

try {
  const [project, ...ids] = process.argv.slice(2);
  if (!ids.length || new Set(ids).size !== ids.length) throw new Error('Specify a project and distinct agent IDs.');
  const agents = Object.fromEntries(ids.map(id => [id, specialist(project, id)]));
  console.log(JSON.stringify({ agents }, null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
