import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { isScalar, parseDocument, visit } from 'yaml';
import { DEFINITION_CAP, PROJECT_AGENTS, readDefinition } from '../plugins/aidrian/lib/hosts/claude-code-agents.mjs';
import { projectSkillId } from '../plugins/aidrian/opencode/install.mjs';
import { projectSpecialistId, reservedSpecialist } from '../plugins/aidrian/opencode/orchestration.mjs';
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

export function sources(project) {
  const root = realpathSync(project);
  let directory = root;
  // readDefinition normally follows links. Reject linked ancestors before listing any children.
  for (const part of PROJECT_AGENTS.split('/')) {
    directory = join(directory, part);
    if (!lstatSync(directory).isDirectory()) throw new Error('Expected an unlinked directory');
  }
  return { project: root, directory, files: new Set(readdirSync(directory)) };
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

export function unlinkedText(file, id) {
  const entry = lstatSync(file);
  if (!entry.isFile() || entry.nlink !== 1) throw new Error(`${id}: expected an unlinked regular file`);
  const source = readDefinition(file);
  if (source?.bytes !== entry.size) throw new Error(`${id}: unreadable, changed or larger than ${DEFINITION_CAP} bytes`);
  return source.text;
}

function projectMeta(input) {
  // Conversion can warn independently of parsing and quote collection keys from the source.
  try {
    const doc = parseDocument(input, { logLevel: 'error' });
    if (doc.errors.length || doc.warnings.length) throw new Error();
    visit(doc, {
      Pair(_, pair) {
        if (!isScalar(pair.key)) throw new Error();
      },
    });
    return doc.toJS();
  } catch {
    throw new Error('Invalid project agent frontmatter');
  }
}

export function specialist({ directory, files }, id) {
  if (!projectSpecialistId(id) || reservedSpecialist(id)) {
    throw new Error('Invalid or reserved project agent ID');
  }
  const filename = `${id}.md`;
  if (!files.has(filename)) throw new Error(`${id}: missing ${filename}`);
  const file = join(directory, filename);
  const text = unlinkedText(file, id);
  const { meta, body } = parseAgentSource(text.replaceAll('\r\n', '\n'), id, projectMeta);
  const { name, description, permissionMode = 'default', skills = [] } = meta;
  if (name !== id || typeof description !== 'string' || !description.trim() || !body) {
    throw new Error(`${id}: expected matching name, description and instructions`);
  }
  if (permissionMode !== 'default') throw new Error(`${id}: unsupported permissionMode`);
  const known = ['name', 'description', 'tools', 'disallowedTools', 'permissionMode', 'skills'];
  const ignored = Object.keys(meta).filter(key => !known.includes(key));
  const warnings = ignored
    .map(key => /^[\w-]+$/.test(key) ? `ignored: ${key}` : 'ignored source field');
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
  const definition = { ...openCodeFields({ file, meta: { description } }, { permissions }), system };
  return { definition, warnings, ignored, file, text, meta, skills, mapped: [...mapped] };
}

export function capabilities(meta) {
  const requested = tools(meta.tools);
  const excluded = tools(meta.disallowedTools ?? []);
  const selected = requested.filter(name => !excluded.includes(name));
  const granted = new Set(selected.map(name => actions.get(name)));
  // OpenCode's edit rule also covers whole-file writes and patches.
  if (!selected.includes('Edit') || !selected.includes('Write')) granted.delete('edit');
  return { requested, excluded, granted };
}
