import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { isScalar, parseDocument, visit } from 'yaml';
import { configAgents } from '../plugins/aidrian/lib/agent-registration.mjs';
import { DEFINITION_CAP, PROJECT_AGENTS, readDefinition } from '../plugins/aidrian/lib/hosts/claude-code-agents.mjs';
import { MAPPED_KEYS, RuleRefusal, acceptDefinition, capabilitiesOf, declaredSkills, permissionsFor, shownValue, systemPrompt } from '../plugins/aidrian/lib/hosts/opencode-agent-files.mjs';
import { sameKey, withoutParserLogging } from '../plugins/aidrian/lib/yaml.mjs';
import { projectSkillId } from '../plugins/aidrian/opencode/skill-catalog.mjs';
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

// The MCP servers this project's own OpenCode config files declare, read with the plugin's own reader so this exporter
// and the sync cannot differ on which servers a project has: a rule for an MCP tool carries either way, and the warning
// about a server the project does not declare is the same warning on both sides. A config file that exists and cannot
// be read refuses the export, as it stops a sync.
// It is passed to the mapping as a function, not as its result, so it runs only for a role that carries an MCP rule:
// a role granting `Read` alone depends on nothing but its own source, as it did before these rules existed, and a
// malformed `opencode.jsonc` neither blocks its export nor the structural comparison that reads root `opencode.json`.
// A caller selecting several roles passes the Map it read once instead, so four config files are statted and parsed
// once per **run** and not once per role (`projectSpecialists`, and the comparison's own `main`).
export function declaredServers(project) {
  const { servers, problem } = configAgents(project);
  // A `RuleRefusal`, like the mapping's own: the reason names the file, and the comparison keeps it rather than
  // generalizing it into "invalid, reserved or missing source" (scripts/opencode-specialist-comparison.mjs).
  if (problem) throw new RuleRefusal(problem);
  return servers;
}

export function unlinkedText(file, id) {
  const entry = lstatSync(file);
  if (!entry.isFile() || entry.nlink !== 1) throw new Error(`${id}: expected an unlinked regular file`);
  const source = readDefinition(file);
  if (source?.bytes !== entry.size) throw new Error(`${id}: unreadable, changed or larger than ${DEFINITION_CAP} bytes`);
  return source.text;
}

// Exported for the containment test (test/frontmatter-containment.test.mjs), which holds the plugin's own reader
// against this one over a generated corpus: a test that rebuilt these steps itself would hold a copy, not this reader.
// `withoutParserLogging` wraps the parse for the reason it wraps the plugin's own (lib/yaml.mjs): an inherited
// `LOG_TOKENS` or `LOG_STREAM`, either of which counts `0` as on, makes this parser print the frontmatter it is given
// to stdout, and this reader is handed a project's own agent definitions.
export function projectMeta(input) {
  // Conversion can warn independently of parsing and quote collection keys from the source.
  try {
    // `uniqueKeys` is passed the comparator the parser uses by default, as the plugin's reader passes it to its own
    // check (lib/yaml.mjs sameKey): one key written twice then means one thing to both commands by construction,
    // rather than by the default here happening to agree with a rule written there (R2-9).
    const doc = withoutParserLogging(() => parseDocument(input, { logLevel: 'error', uniqueKeys: sameKey }));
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

export function specialist({ project, directory, files }, id, mcpServers = () => declaredServers(project)) {
  if (!projectSpecialistId(id) || reservedSpecialist(id)) {
    throw new Error('Invalid or reserved project agent ID');
  }
  const filename = `${id}.md`;
  if (!files.has(filename)) throw new Error(`${id}: missing ${filename}`);
  const file = join(directory, filename);
  const text = unlinkedText(file, id);
  const { meta, body } = parseAgentSource(text.replaceAll('\r\n', '\n'), id, projectMeta);
  const { skills = [] } = meta;
  const ignored = Object.keys(meta).filter(key => !MAPPED_KEYS.includes(key));
  // The verdict on a source is the plugin's own (acceptDefinition), so a document **both readers decode** is accepted
  // or refused by one judgement rather than by two, and the stage that refuses it is the only thing that differs.
  //
  // What the two do not share is which documents they decode. `toJS` above stringifies a root key YAML resolves to
  // something other than text, so `5: note` and `true: note` are an ignored key named `5` or `true` to this exporter
  // and a refusal at the read to `aidrian agents sync`, which **retires the role an earlier sync generated** from the
  // same bytes. Closing that means deciding whether the mapping reads a key by this reader's own stringification, which
  // is the mapping-policy question `docs/adr/0001-carry-the-pinned-yaml-parser.md` leaves to the slice that owns what
  // the sync does with a read value; it is not something this file can settle by itself.
  const refused = acceptDefinition({ fields: meta, ignored, body, id });
  if (refused) throw new Error(`${id}: ${refused}`);
  const warnings = ignored.map(key => `ignored: ${shownValue(key)}`);
  const { mapped, warnings: unresolved } = declaredSkills(skills, id, projectSkillId);
  warnings.push(...unresolved);
  const { permissions, warnings: restricted } = permissionsFor({ tools: meta.tools, disallowedTools: meta.disallowedTools, skills: mapped, mcpServers });
  warnings.push(...restricted);
  const { system, warnings: preload } = systemPrompt({ body, skills, mapped: [...mapped], permissions });
  warnings.push(...preload);
  const definition = { ...openCodeFields({ file, meta: { description: meta.description } }, { permissions }), system };
  return { definition, warnings, ignored, file, text, meta, skills, mapped: [...mapped] };
}
