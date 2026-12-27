// The one mapping from a project's own agent definition to an OpenCode role (lib/hosts/opencode-agent-files.mjs):
// the permission table, the skill rules, the prompt a role reads about what it lost, the generated file's shape, and
// that the checkout exporter's YAML reader and the plugin's built-in reader agree on one fixture definition.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { translate } from '../plugins/aidrian/lib/agent-registration.mjs';
import { definitionFields } from '../plugins/aidrian/lib/frontmatter.mjs';
import { PROJECT_AGENTS } from '../plugins/aidrian/lib/hosts/claude-code-agents.mjs';
import {
  DISCOVERY_FOLDERS, GENERATED_MARKER, TARGET_FOLDER, acceptDefinition, capabilitiesOf, carriedPermissions,
  declaredSkills, definitionBytes, grantsMoreThan,
  WIDENED_SKILLS, deniedFirstAsks, generatedByUs, permissionsFor, renderDefinition, shownValue, systemPrompt, toolList,
} from '../plugins/aidrian/lib/hosts/opencode-agent-files.mjs';
import { PROJECT_AGENT_FOLDER } from '../plugins/aidrian/lib/hosts/opencode.mjs';
import { projectSkillId } from '../plugins/aidrian/opencode/skill-catalog.mjs';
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

  assert.deepEqual([...capabilitiesOf({ tools: ['Write', 'Edit'] }).granted], ['edit']);
});

// The gate that catches a native entry granting more than its source reads `granted` (opencode-specialist-comparison.mjs
// wider), so what a source grants must be the very table a generated role is written from. Read twice, the two answers
// drifted: `shell` and `subagent` were granted for a source carrying Bash or Agent without both Write and Edit, which
// is an ordinary agent shape, so a hand-written entry carrying shell:* passed the gate meant to catch it.
test('what a source grants is what the permission table asks for, for every shape', () => {
  for (const tools of [['Read', 'Bash'], ['Read', 'Agent'], ['Read', 'Write', 'Bash'], ['Read', 'Edit', 'Bash', 'Agent'],
    ['Read', 'Write', 'Edit', 'Bash', 'Agent'], ['Write', 'Edit'], ['Read', 'Skill'], ['Read']]) {
    const { granted } = capabilitiesOf({ tools });
    const asks = permissionsFor({ tools }).permissions.filter((rule) => rule.effect === 'ask' && rule.resource === '*').map((rule) => rule.action);
    assert.deepEqual([...granted].sort(), asks.sort(), tools.join(', '));
  }
  assert.deepEqual([...capabilitiesOf({ tools: ['Read', 'Bash'] }).granted], ['read'], 'Bash alone opens no shell');
});

// The leg the unattended-write residual rests on: nothing this mapping writes can act without a permission answer, and
// a session no Human attends is the one that cannot give one. An `allow` effect, or a `*`/`*` deny no longer first,
// removes that leg, so it fails here rather than shifting the residual in silence.
test('every permission table is denied first and asks for the rest, never allowing', () => {
  const skills = new Set(['knowledge']);
  const shapes = [
    {}, { tools: [] }, { tools: ['Read'] }, { tools: ['Read'], skills },
    { tools: ['Read', 'Skill'], skills }, { tools: ['Read', 'Skill'], disallowedTools: ['Skill'], skills },
    { tools: ['Read', 'Write', 'Edit', 'Bash', 'Agent', 'Glob', 'Grep', 'WebFetch', 'WebSearch', 'AskUserQuestion'], skills },
    { tools: 'Read, Write, Edit, Bash', disallowedTools: 'Bash' },
  ];
  for (const shape of shapes) {
    const { permissions } = permissionsFor(shape);
    assert.equal(deniedFirstAsks(permissions), true, JSON.stringify(shape));
    assert.deepEqual(permissions.filter((rule) => rule.effect === 'allow'), [], JSON.stringify(shape));
  }
  // The invariant's own reading, so a table that broke it would be caught rather than passed.
  assert.equal(deniedFirstAsks([{ action: 'read', resource: '*', effect: 'ask' }]), false);
  assert.equal(deniedFirstAsks([{ action: '*', resource: '*', effect: 'deny' }, { action: 'shell', resource: '*', effect: 'allow' }]), false);
  assert.equal(deniedFirstAsks([]), false);
});

// One verdict on an explicit empty value, for both readers: refused, with a reason that names what the file holds
// rather than a scoped or wildcard rule it does not. The built-in reader hands such a field over as `''` and YAML as
// `null`, `[]` is how a definition says "no tools at all", and leaving the key out is how it inherits.
test('an explicit empty tools value is refused by its own reason, whichever reader read it', () => {
  for (const value of ['', '  ', null]) {
    assert.throws(() => toolList(value), /Expected a list of tools; write a value, or leave the key out/u, JSON.stringify(value));
  }
  assert.deepEqual(toolList([]), []);
  assert.deepEqual(asked(permissionsFor({ tools: [] }).permissions), []);
  // The shared verdict refuses the field before any mapping runs, for the `''` of one reader and the `null` of the other.
  for (const value of ['', null]) {
    for (const key of ['tools', 'disallowedTools', 'skills', 'permissionMode', 'description', 'name']) {
      const refused = acceptDefinition({ fields: { name: 'local-reviewer', description: 'Reviews.', [key]: value }, body: 'Review.', id: 'local-reviewer' });
      assert.match(refused ?? '', new RegExp(`^\`${key}\` has an empty value`, 'u'), `${key}=${JSON.stringify(value)}`);
    }
  }
});

// S2's reading, stated: a skill the source declared gets its own `ask` rule even where the source's `tools` list leaves
// `Skill` off, and because that widens an explicit allowlist, `preview` says so.
test('a declared skill widens an explicit tools list with a warning that names it', () => {
  const explicit = permissionsFor({ tools: ['Read'], skills: new Set(['knowledge', 'lesson']) });
  assert.deepEqual(asked(explicit.permissions), ['read:*', 'skill:knowledge', 'skill:lesson']);
  assert.deepEqual(explicit.warnings, [`${WIDENED_SKILLS}knowledge, lesson`]);
  assert.match(WIDENED_SKILLS, /^declared skills widen its tools list/u);
  // No widening where the source asked for Skill itself, or inherited every tool.
  assert.deepEqual(permissionsFor({ tools: ['Read', 'Skill'], skills: new Set(['knowledge']) }).warnings, []);
  assert.deepEqual(permissionsFor({ skills: new Set(['knowledge']) }).warnings, ['inherited tools narrowed to local discovery']);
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

// What an installed definition already grants is read back off its frontmatter alone. A search of the whole file
// matched a `permissions:` line in the role's own instructions as readily as the field, so a deny-only example in the
// body answered for a frontmatter table this reader cannot read -- a hand edit to a YAML block list -- and an
// over-budget run then read a shell grant as no wider than a read-only source and left it installed.
test('an installed definition`s grants are read back from its frontmatter, never from its instructions', () => {
  const asks = (action) => [{ action: '*', resource: '*', effect: 'deny' }, { action, resource: '*', effect: 'ask' }];
  const file = (fields, body) => `---\n${GENERATED_MARKER}\ndescription: "A role."\nmode: subagent\n${fields}\n---\n\n${body}\n`;
  const written = (action) => `permissions: ${JSON.stringify(asks(action))}`;
  // The field as renderDefinition writes it is read back and compared.
  assert.deepEqual(carriedPermissions(file(written('shell'), 'Review it.')), asks('shell'));
  assert.equal(grantsMoreThan(file(written('shell'), 'Review it.'), asks('read')), true);
  assert.equal(grantsMoreThan(file(written('read'), 'Review it.'), asks('read')), false);
  // A table this reader cannot read back, with a deny-only example standing at the start of a line of the body.
  const example = `permissions: ${JSON.stringify([{ action: '*', resource: '*', effect: 'deny' }])}`;
  const edited = file('permissions:\n  - action: shell\n    resource: "*"\n    effect: ask', `Write it as\n${example}\nand nothing else.`);
  assert.equal(carriedPermissions(edited), null, 'a block list is a table whose grants are unknown');
  assert.equal(grantsMoreThan(edited, asks('read')), true, 'unknown counts as wider, so the installed rules are retired');
  // Two of them in the frontmatter: which one the host reads is YAML's answer and not this reader's.
  assert.equal(carriedPermissions(file(`${written('read')}\n${written('shell')}`, 'Review it.')), null);
  // No frontmatter block at all, and a `permissions:` line in the text: nothing is read back from it.
  assert.equal(carriedPermissions(`${written('read')}\n`), null);
});

// The one risk the two readers carry: the checkout exporter reads YAML and the plugin reads frontmatter with Node
// built-ins alone. Each fixture below is run through both, because the **mapping** has to be the same one: a block list
// whose second item is indented deeper reads as one folded scalar in YAML and as two tools in a reader that trims each
// line, which granted a shell the source never carried (R1-1), and a definition with no `name` was refused by one and
// written by the other.
//
// What this table holds, and what it no longer does. The rule is: **where both readers accept a definition, the
// permissions and the warnings are equal.** The old second rule -- the exporter refuses, so the plugin must refuse too
// -- is gone with the validator behind it. A source is read by nothing but these two readers: no host ever loads it
// (DISCOVERY_FOLDERS names the folders a host reads, and the sources are in none of them), and the definition this
// command generates carries no text from a key the mapping does not read. So the plugin accepts frontmatter the
// exporter's YAML reader rejects, by design, and each such row says so with `exporterRefuses`. Chasing that direction
// cost three rounds of false refusals, each of which retires a working role.
// A newly accepted form belongs in this table. That is this table's convention and no gate: which inputs the readers
// accept is a grammar, not a set a test can enumerate, so nothing here fails merely because a row is missing. What
// does fail is the rule above, on every row that is here.
const FIXTURES = [
  { title: 'tools as one comma-separated string, with ignored keys and skills', accepted: true, lines: [
    'tools: Read, Grep, Glob, ToolSearch, mcp__supabase__execute_sql', 'model: sonnet',
    'skills:', '  - knowledge', '  - nothing:here', 'mcpServers:', '  supabase:', '    command: ["npx", "supabase"]'] },
  { title: 'a flow sequence of quoted and plain tools', accepted: true, lines: ['tools: [Read, "Grep", \'Glob\']'] },
  { title: 'a block list at one indentation', accepted: true, lines: ['tools:', '  - Read', '  - Grep'] },
  { title: 'a block list at column zero', accepted: true, lines: ['tools:', '- Read', '- Grep'] },
  { title: 'an exclusion that closes editing', accepted: true, lines: ['tools: [Read, Write, Edit, Bash]', 'disallowedTools: [Edit]'] },
  { title: 'no tools at all, the key left out', accepted: true, lines: [] },
  { title: 'an empty tools list written as []', accepted: true, lines: ['tools: []'] },
  { title: 'an ignored key carrying a balanced flow collection', accepted: true, lines: ['extra: [a, b]'] },
  { title: 'an ignored key carrying a block scalar', accepted: true, lines: ['notes: |', '  hello'] },
  { title: 'an ignored key carrying a balanced nested flow collection', accepted: true, lines: ['model: {a: [1, 2], b: {c: 3}}'] },
  { title: 'an ignored key carrying a block scalar with both indicators', accepted: true, lines: ['notes: |2-', '  hi'] },
  { title: 'an ignored plain value holding a colon no space follows', accepted: true, lines: ['model: a:b'] },

  // A key the mapping does not read is recorded by name and its value is neither read nor judged, so each of these is
  // registered, and the exporter's YAML reader refuses several of them. That direction is the design: no host loads a
  // source, and no text of such a value reaches the definition this command generates. Every one of these was refused
  // here at some point, and each refusal retired a role that worked.
  { title: 'an ignored plain value whose comment holds a colon', accepted: true, lines: ['model: sonnet # fallback: haiku'] },
  { title: 'an ignored quoted value with a comment after it', accepted: true, lines: ['model: "sonnet" # a note'] },
  { title: 'an ignored flow map keyed by a boolean and by its quoted spelling', accepted: true, lines: ['model: {true: 1, "true": 2}'] },
  { title: 'an ignored flow map keyed by plain numbers', accepted: true, lines: ['model: {1: a, 2: b}'] },
  { title: 'an ignored flow sequence holding a quote inside a plain scalar', accepted: true, lines: ['model: [a, a"b]'] },
  { title: 'an ignored key whose value is a comment, with its block below', accepted: true, lines: ['servers: # the list', '  one: two'] },
  { title: 'an ignored plain value folded over the line below it', accepted: true, lines: ['model: sonnet', '  and more'] },
  { title: 'an ignored key carrying an anchor inside a flow collection', accepted: true, lines: ['model: [a, &x b]'] },
  { title: 'an ignored key carrying a tag', accepted: true, exporterRefuses: true, lines: ['extra: !private value'] },
  { title: 'an ignored flow sequence of adjacent quoted scalars', accepted: true, exporterRefuses: true, lines: ['model: ["a" "b"]'] },
  { title: 'an ignored flow collection holding an unresolved alias', accepted: true, exporterRefuses: true, lines: ['model: [*a]'] },
  { title: 'an ignored flow map with an implicitly keyed duplicate', accepted: true, exporterRefuses: true, lines: ['model: {a, a: 2}'] },
  { title: 'an ignored flow map keyed by two numbers of one value', accepted: true, exporterRefuses: true, lines: ['model: {1: a, 1.0: b}'] },
  { title: 'an ignored plain value whose colon is followed by a tab', accepted: true, exporterRefuses: true, lines: ['model: a:\tb'] },
  { title: 'an ignored flow collection with a line below it', accepted: true, exporterRefuses: true, lines: ['model: []', '  a: 1'] },
  { title: 'an ignored quoted value with a line below it', accepted: true, exporterRefuses: true, lines: ['model: "a"', '  b'] },
  { title: 'an ignored block scalar whose body is under its header`s indentation', accepted: true, exporterRefuses: true, lines: ['notes: |2', ' hi'] },
  { title: 'an ignored plain value that opens a nested mapping', accepted: true, exporterRefuses: true, lines: ['model: a: b'] },
  { title: 'an ignored flow collection closed by the other kind of bracket', accepted: true, exporterRefuses: true, lines: ['model: [{]}'] },
  { title: 'an ignored key whose block scalar header holds an extra character', accepted: true, exporterRefuses: true, lines: ['model: |2x', '  hi'] },
  { title: 'an ignored key carrying a quoted value with an escape no loader reads', accepted: true, exporterRefuses: true, lines: ['model: ["\\q"]'] },
  { title: 'an ignored key carrying an indented block list', accepted: true, lines: ['servers:', '  - one', '  - two'] },
  { title: 'an ignored key whose block list items sit at different indentations', accepted: true, lines: ['servers:', '  - one', '    - two'] },

  // The needed keys, whose values this reader does read, because the mapping writes them into the generated role: a
  // value it cannot read plainly is refused by both readers, and the refusal is a verdict on the source.
  { title: 'an explicit empty tools', lines: ['tools:'] },
  { title: 'an explicit empty disallowedTools', lines: ['tools: [Read]', 'disallowedTools:'] },
  { title: 'an explicit empty skills', lines: ['skills:'] },
  { title: 'an explicit empty permissionMode', lines: ['permissionMode:'] },
  { title: 'tools indented deeper on the second item', lines: ['tools:', '- Edit', '  - Bash'] },
  { title: 'tools indented deeper on the second item, both indented', lines: ['tools:', '  - Edit', '    - Bash'] },
  { title: 'disallowedTools indented deeper on the second item', lines: ['tools: [Read, Write, Edit, Bash]', 'disallowedTools:', '  - Edit', '    - Bash'] },
  { title: 'skills indented deeper on the second item', lines: ['skills:', '  - knowledge', '    - lesson'] },
  { title: 'tools as an anchor', lines: ['tools: &shared [Read]'] },
  { title: 'a scoped tool rule', lines: ['tools: [Bash(git diff:*)]'] },
  { title: 'a nondefault permission mode', lines: ['permissionMode: acceptEdits'] },
  { title: 'a frontmatter key no reader can name plainly', lines: ['"a key": value'] },
  { title: 'no name at all', omit: ['name'], lines: [] },
  { title: 'no description', omit: ['description'], lines: [] },
  { title: 'no instructions below the frontmatter', body: '', lines: [] },
  { title: 'a name that is not the file name', lines: [], nameValue: 'elsewhere' },
];
// What each reader makes of one definition: { permissions, warnings } or { problem }.
const exportedVerdict = (project, id) => {
  try {
    const { definition, warnings } = specialist(sources(project), id);
    return { permissions: definition.permissions, warnings };
  } catch (error) {
    return { problem: error.message };
  }
};

const builtInVerdict = (id, text) => {
  const read = translate({ id, file: `${PROJECT_AGENTS}/${id}.md`, text });
  return read.problem ? { problem: read.problem } : { permissions: read.permissions, warnings: read.warnings };
};

test('the YAML exporter and the built-in reader map every fixture they both accept the same way', (t) => {
  const project = mkdtempSync(path.join(tmpdir(), 'aidrian-agent-files-'));
  t.after(() => rmSync(project, { force: true, recursive: true }));
  mkdirSync(path.join(project, PROJECT_AGENTS), { recursive: true });
  const id = 'local-reviewer';
  let accepted = 0;
  let refusedThere = 0;
  for (const fixture of FIXTURES) {
    const omit = fixture.omit ?? [];
    const head = [
      ...(omit.includes('name') ? [] : [`name: ${fixture.nameValue ?? id}`]),
      ...(omit.includes('description') ? [] : ['description: Reviews a change against the project rules.']),
    ];
    const text = `---\n${[...head, ...fixture.lines].join('\n')}\n---\n\n${fixture.body ?? 'Review the change.'}\n`;
    writeFileSync(path.join(project, PROJECT_AGENTS, `${id}.md`), text);
    const exported = exportedVerdict(project, id);
    const built = builtInVerdict(id, text);
    if (!fixture.accepted) {
      // What the exporter makes of it is no longer part of the contract: it resolves an anchor in a needed key's value
      // that this reader refuses to guess at, and the mapping is what the two have to agree on.
      assert.ok(built.problem, `${fixture.title}: the built-in reader accepted a form the table refuses`);
      continue;
    }
    assert.equal(built.problem, undefined, `${fixture.title}: the built-in reader refused: ${built.problem}`);
    if (fixture.exporterRefuses) {
      assert.ok(exported.problem, `${fixture.title}: the exporter reads this now, so the row no longer needs exporterRefuses`);
      refusedThere += 1;
      continue;
    }
    assert.equal(exported.problem, undefined, `${fixture.title}: the exporter refused: ${exported.problem}`);
    assert.deepEqual(built.permissions, exported.permissions, fixture.title);
    assert.deepEqual(built.warnings, exported.warnings, fixture.title);
    accepted += 1;
  }
  // Floors against degeneracy, not measures of coverage: the first catches a table that stopped holding forms both
  // readers accept, the second one that stopped holding the forms only the plugin reads.
  assert.ok(accepted >= 6, 'the table holds forms both readers accept');
  assert.ok(refusedThere >= 6, 'the table holds forms the plugin reads and the exporter does not');
});
