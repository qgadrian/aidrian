import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { isScalar, parseDocument, visit } from 'yaml';
import { DEFINITION_CAP, PROJECT_AGENTS, readDefinition } from '../plugins/aidrian/lib/hosts/claude-code-agents.mjs';
import { capabilitiesOf, declaredSkills, permissionsFor, systemPrompt } from '../plugins/aidrian/lib/hosts/opencode-agent-files.mjs';
import { projectSkillId } from '../plugins/aidrian/opencode/install.mjs';
import { projectSpecialistId, reservedSpecialist } from '../plugins/aidrian/opencode/orchestration.mjs';
import { openCodeFields, parseAgentSource } from './build.mjs';

// The mapping itself lives in the plugin (lib/hosts/opencode-agent-files.mjs), so `aidrian agents sync` and this
// reviewer's export cannot disagree about what one definition means. This file keeps its YAML reader and its refusals.
export { capabilitiesOf as capabilities };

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
  const { mapped, warnings: unresolved } = declaredSkills(skills, id, projectSkillId);
  warnings.push(...unresolved);
  const { permissions, warnings: restricted } = permissionsFor({ tools: meta.tools, disallowedTools: meta.disallowedTools, skills: mapped });
  warnings.push(...restricted);
  const { system, warnings: preload } = systemPrompt({ body, skills, mapped: [...mapped], permissions });
  warnings.push(...preload);
  const definition = { ...openCodeFields({ file, meta: { description } }, { permissions }), system };
  return { definition, warnings, ignored, file, text, meta, skills, mapped: [...mapped] };
}
