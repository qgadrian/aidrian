// The one mapping from a project's own agent definition to an OpenCode role (lib/hosts/opencode-agent-files.mjs):
// the permission table, the skill rules, the prompt a role reads about what it lost, the generated file's shape, and
// that the checkout exporter's YAML reader and the plugin's built-in reader agree on one fixture definition.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { definitionFields } from '../plugins/aidrian/lib/frontmatter.mjs';
import { PROJECT_AGENTS } from '../plugins/aidrian/lib/hosts/claude-code-agents.mjs';
import {
  DISCOVERY_FOLDERS, GENERATED_MARKER, TARGET_FOLDER, capabilitiesOf, declaredSkills, generatedByUs,
  permissionsFor, renderDefinition, systemPrompt, toolList,
} from '../plugins/aidrian/lib/hosts/opencode-agent-files.mjs';
import { PROJECT_AGENT_FOLDER } from '../plugins/aidrian/lib/hosts/opencode.mjs';
import { projectSkillId } from '../plugins/aidrian/opencode/install.mjs';
import { sources, specialist } from '../scripts/opencode-specialist-source.mjs';

const NEEDED = ['name', 'description', 'tools', 'disallowedTools', 'permissionMode', 'skills'];
const asked = (permissions) => permissions.filter((rule) => rule.effect === 'ask').map((rule) => `${rule.action}:${rule.resource}`);

test('the folder the sync writes is the one the adapter declares, and discovery covers every spelling the host reads', () => {
  assert.equal(TARGET_FOLDER, PROJECT_AGENT_FOLDER);
  assert.equal(TARGET_FOLDER, '.opencode/agents');
  // OpenCode 2.6.7's config-agent scan: {agent,agents}/**/*.md and {mode,modes}/*.md.
  assert.deepEqual(DISCOVERY_FOLDERS.map(({ folder }) => folder), ['.opencode/agent', '.opencode/agents', '.opencode/mode', '.opencode/modes']);
  assert.deepEqual(DISCOVERY_FOLDERS.map(({ recursive }) => recursive), [true, true, false, false]);
  assert.equal(DISCOVERY_FOLDERS.some(({ folder }) => folder === TARGET_FOLDER), true);
});

test('everything is denied first, and only a mapped tool is asked for', () => {
  const plain = permissionsFor({ tools: ['Read', 'Glob', 'Grep', 'Skill'] });
  assert.deepEqual(plain.permissions[0], { action: '*', resource: '*', effect: 'deny' });
  assert.deepEqual(asked(plain.permissions), ['read:*', 'glob:*', 'grep:*', 'skill:*']);
  assert.deepEqual(plain.unmapped, []);
  assert.deepEqual(plain.warnings, []);

  const inherited = permissionsFor({});
  assert.deepEqual(asked(inherited.permissions), ['read:*', 'glob:*', 'grep:*']);
  assert.deepEqual(inherited.warnings, ['inherited tools narrowed to local discovery']);

  const excluded = permissionsFor({ tools: ['Read', 'Grep'], disallowedTools: ['Grep'] });
  assert.deepEqual(asked(excluded.permissions), ['read:*']);
});

test('edit, shell and delegation each need both Write and Edit', () => {
  const half = permissionsFor({ tools: ['Read', 'Write', 'Bash', 'Agent'] });
  assert.deepEqual(asked(half.permissions), ['read:*']);
  assert.deepEqual(half.unmapped, ['Write', 'Bash', 'Agent']);

  const whole = permissionsFor({ tools: ['Read', 'Write', 'Edit', 'Bash', 'Agent'] });
  assert.deepEqual(asked(whole.permissions), ['read:*', 'edit:*', 'shell:*', 'subagent:*']);
  assert.deepEqual(whole.unmapped, []);

  assert.deepEqual([...capabilitiesOf({ tools: ['Read', 'Write', 'Bash'] }).granted].sort(), ['read', 'shell']);
  assert.deepEqual([...capabilitiesOf({ tools: ['Write', 'Edit'] }).granted], ['edit']);
});

test('a scoped or wildcard tool rule is refused rather than mapped', () => {
  for (const rule of [['Bash(git diff:*)'], ['mcp__supabase__*'], 'Bash(git*)', [1]]) {
    assert.throws(() => toolList(rule), /plain tool names/);
  }
  // An MCP tool's plain name is a name, so it reads and then carries nothing over.
  const mcp = permissionsFor({ tools: ['Read', 'ToolSearch', 'mcp__supabase__execute_sql'] });
  assert.deepEqual(mcp.unmapped, ['ToolSearch', 'mcp__supabase__execute_sql']);
  assert.deepEqual(asked(mcp.permissions), ['read:*']);
});

test('a declared skill gets an exact ask rule unless Skill is granted generally or excluded', () => {
  const { mapped, warnings } = declaredSkills(['knowledge', 'aidrian:lesson', 'nothing:here'], 'reviewer', projectSkillId);
  assert.deepEqual([...mapped], ['knowledge', 'lesson']);
  assert.deepEqual(warnings, ['unresolved skill: nothing:here']);

  const exact = permissionsFor({ tools: ['Read'], skills: mapped });
  assert.deepEqual(asked(exact.permissions), ['read:*', 'skill:knowledge', 'skill:lesson']);

  const general = permissionsFor({ tools: ['Read', 'Skill'], skills: mapped });
  assert.deepEqual(asked(general.permissions), ['read:*', 'skill:*']);

  const off = permissionsFor({ tools: ['Read', 'Skill'], disallowedTools: ['Skill'], skills: mapped });
  assert.deepEqual(asked(off.permissions), ['read:*']);
  assert.deepEqual(off.warnings, ['Skill excluded; declared skills unresolved']);

  assert.throws(() => declaredSkills('knowledge', 'reviewer', projectSkillId), /expected a list of skill IDs/);
});

test('a generated file carries the marker first and names every loss to the role itself', () => {
  const { system, warnings } = systemPrompt({ body: 'Review the diff.', skills: ['knowledge'], mapped: ['knowledge'], permissions: permissionsFor({ tools: ['Read'], skills: new Set(['knowledge']) }).permissions });
  assert.deepEqual(warnings, ['no skill preload']);
  const text = renderDefinition({
    id: 'local-reviewer',
    description: 'Reviews the diff.',
    permissions: [{ action: '*', resource: '*', effect: 'deny' }],
    prompt: system,
    lostTools: ['ToolSearch', 'mcp__supabase__execute_sql'],
    lostSettings: ['model', 'mcpServers'],
  });
  assert.equal(text.startsWith(`---\n${GENERATED_MARKER}\n`), true);
  assert.equal(generatedByUs(text), true);
  assert.equal(generatedByUs(text.replace(`${GENERATED_MARKER}\n`, '')), false);
  assert.match(text, /\ndescription: "Reviews the diff\."\nmode: subagent\npermissions: \[/);
  const lines = text.split('\n');
  const first = lines.indexOf('Report unavailable skills and unsupported checks as unresolved.');
  assert.deepEqual(lines.slice(first + 1, first + 4), [
    'Tools your source grants are unavailable to you here: ToolSearch, mcp__supabase__execute_sql.',
    'Report work that needs them as blocked with the tool named, and never substitute another route.',
    'Settings of your source that do not apply here: model, mcpServers.',
  ]);
  assert.match(text, /Source skills \(not preloaded\): knowledge\.\n/);
  assert.match(text, /Review the diff\.\n$/);
});

test('a malformed, reserved or empty role is refused rather than rendered', () => {
  const base = { description: 'Reviews.', permissions: [], prompt: 'Review.' };
  for (const id of ['Local-Reviewer', '-reviewer', 'aidrian-reviewer', 'coordinator', 'orchestrator', 'main', '']) {
    assert.throws(() => renderDefinition({ ...base, id }), /Invalid or reserved project agent ID/, id);
  }
  assert.throws(() => renderDefinition({ ...base, id: 'reviewer', description: '  ' }), /expected a description/);
  assert.throws(() => renderDefinition({ ...base, id: 'reviewer', prompt: '' }), /expected instructions/);
});

// The one risk the two readers carry: the checkout exporter reads YAML and the plugin reads frontmatter with Node
// built-ins alone. On this definition they must produce the same permissions and the same warnings.
test('the YAML exporter and the built-in reader agree on one definition', (t) => {
  const project = mkdtempSync(path.join(tmpdir(), 'aidrian-agent-files-'));
  t.after(() => rmSync(project, { force: true, recursive: true }));
  mkdirSync(path.join(project, PROJECT_AGENTS), { recursive: true });
  const text = [
    '---',
    'name: local-reviewer',
    'description: Reviews a change against the project rules.',
    'tools: Read, Grep, Glob, ToolSearch, mcp__supabase__execute_sql',
    'model: sonnet',
    'skills:',
    '  - knowledge',
    '  - nothing:here',
    'mcpServers:',
    '  supabase:',
    '    command: ["npx", "supabase"]',
    '---',
    '',
    'Review the change.',
    '',
  ].join('\n');
  writeFileSync(path.join(project, PROJECT_AGENTS, 'local-reviewer.md'), text);
  const exported = specialist(sources(project), 'local-reviewer');

  const { fields, ignored, problem } = definitionFields(text, { needed: NEEDED });
  assert.equal(problem, null);
  assert.deepEqual(ignored, exported.ignored);
  const { mapped, warnings: unresolved } = declaredSkills(fields.skills, 'local-reviewer', projectSkillId);
  const { permissions, warnings: restricted, unmapped } = permissionsFor({ tools: fields.tools, disallowedTools: fields.disallowedTools, skills: mapped });
  const { warnings: preload } = systemPrompt({ body: 'Review the change.', skills: fields.skills, mapped: [...mapped], permissions });
  const warnings = [...ignored.map((key) => `ignored: ${key}`), ...unresolved, ...restricted, ...preload];
  assert.deepEqual(permissions, exported.definition.permissions);
  assert.deepEqual(warnings, exported.warnings);
  assert.deepEqual(unmapped, ['ToolSearch', 'mcp__supabase__execute_sql']);
  assert.deepEqual([...mapped], exported.mapped);
});
