import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PREFIX } from '../scripts/build.mjs';
import { PROJECT_AGENTS } from '../plugins/aidrian/lib/hosts/claude-code-agents.mjs';
import { ATTENDED_CAVEAT, EXTERNAL_CAVEAT, PERMISSION_CAVEAT, PRECEDENCE_CAVEAT } from '../plugins/aidrian/lib/hosts/opencode-agent-files.mjs';
import { nativeRoles } from '../plugins/aidrian/opencode/orchestration.mjs';
import { readCatalog } from '../plugins/aidrian/opencode/agents.mjs';
import { projectSpecialists } from '../scripts/opencode-project-specialists.mjs';
import { declaredServers } from '../scripts/opencode-specialist-source.mjs';
import { verifyOffer, verifyResume } from '../scripts/opencode-project-specialists-proof.mjs';

const script = join(import.meta.dirname, '../scripts/opencode-project-specialists.mjs');
const review = [PERMISSION_CAVEAT, EXTERNAL_CAVEAT, PRECEDENCE_CAVEAT, ATTENDED_CAVEAT].join('\n');

const releases = ['2.6.4', '2.6.6', '2.12.34'];
const invalidVersions = ['2.06.4', '2.6', '2.6.6-beta', '1.9.9', '3.0.0'];

test('the editor must see worktree removal alongside editing, but not delegation', () => {
  const tools = ['edit', 'write', 'read', 'shell', 'question', 'glob', 'grep', 'skill', 'opencode_worktree_remove'];
  const text = 'Role-synthetic-editor Synthetic-knowledge-marker Synthetic-local-guide-marker';
  const check = (version, names = tools) => verifyOffer(version, 'synthetic-editor', { tools: names, text });
  for (const version of releases) {
    check(version);
    for (const name of tools) assert.throws(() => check(version, tools.filter(tool => tool !== name)), { message: `Missing ${name}` });
    assert.throws(() => check(version, [...tools, 'subagent']));
  }
  for (const version of invalidVersions) assert.throws(() => check(version), assert.AssertionError);
});

test('the reviewer sees discovery tools only and cannot load knowledge unattended', () => {
  const tools = ['skill', 'read', 'grep', 'glob'];
  const text = 'Role-synthetic-reviewer Synthetic-knowledge-marker';
  const rejected = 'permission.rejected: non-interactive run cannot ask';
  const check = (version, result, names = tools) => verifyOffer(version, 'synthetic-reviewer', { tools: names, text }, result);
  for (const version of releases) {
    check(version, rejected);
    assert.throws(() => check(version, rejected, [...tools, 'opencode_worktree_remove']));
    assert.throws(() => check(version, rejected, ['read', 'glob', 'skill']));
    for (const result of ['permission.rejected', 'non-interactive run cannot ask', `${rejected} Body-knowledge-marker`]) {
      assert.throws(() => check(version, result));
    }
  }
  for (const version of invalidVersions) assert.throws(() => check(version, rejected), assert.AssertionError);
});

// Resume is the clause the offer proof cannot cover: it is a second dispatch that must reach the child the
// first one created, under the project's own name, so the check is on the host's recorded calls, not on the export.
test('a resume reaches the first child under the original project name, carrying the role prompt again', () => {
  const agent = 'synthetic-editor';
  const [root, child] = ['ses_root', 'ses_child'];
  const rows = version => [
    { version, sessionID: root, parentID: null, tool: 'subagent', agent: 'build', target: agent, resumed: null },
    { version, sessionID: child, parentID: root, tool: 'read', agent, target: null, resumed: null },
    { version, sessionID: root, parentID: null, tool: 'subagent', agent: 'build', target: agent, resumed: child },
    { version, sessionID: child, parentID: root, tool: 'read', agent, target: null, resumed: null },
  ];
  const carried = [false, true, false, true];
  for (const version of releases) {
    verifyResume(version, agent, rows(version), carried);
    const second = rows(version).map((row, at) => at > 1 && row.sessionID === child ? { ...row, sessionID: 'ses_second' } : row);
    assert.throws(() => verifyResume(version, agent, second, carried), 'a fresh second child must not pass as a resume');
    const started = rows(version).map((row, at) => at === 2 ? { ...row, resumed: null } : row);
    assert.throws(() => verifyResume(version, agent, started, carried), 'a resume without the child session ID must fail');
    const prefixed = rows(version).map(row => ({ ...row, target: row.target && `${PREFIX}${agent}`,
      agent: row.agent === agent ? `${PREFIX}${agent}` : row.agent }));
    assert.throws(() => verifyResume(version, agent, prefixed, carried), 'a packaged prefix on the role name must fail');
    assert.throws(() => verifyResume(version, agent, rows(version), [false, true, false, false]),
      'the resumed turn must still carry the role prompt');
    assert.throws(() => verifyResume(version, agent, rows(version).slice(0, 3), carried.slice(0, 3)), 'a missing resumed turn must fail');
    const drifted = rows(version).map((row, at) => at === 3 ? { ...row, version: '2.0.0' } : row);
    assert.throws(() => verifyResume(version, agent, drifted, carried), 'records must share one run version');
  }
  for (const version of invalidVersions) assert.throws(() => verifyResume(version, agent, rows(version), carried), assert.AssertionError);
});

function setup(t, fields = '', skills = 'sample:guide') {
  const project = mkdtempSync(join(tmpdir(), 'specialists-'));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const dir = join(project, PROJECT_AGENTS);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'local.md'), `---
name: local
description: "Check: examples"
skills: [${skills}]
${fields}
---
Keep this.
---
And this.`);
  function run(...ids) {
    const warnings = [];
    const { agents } = projectSpecialists(project, ids, message => warnings.push(message));
    return { agents, warnings: warnings.join('\n') };
  }
  return { project, dir, run };
}

test('importing with the exporter in argv leaves output, exit code and project untouched', t => {
  const { project, dir } = setup(t);
  const before = readdirSync(project, { recursive: true });
  const file = join(dir, 'local.md');
  const source = readFileSync(file);
  // process-proof: eval can put the script path in argv[1] without making it the entry point.
  const result = spawnSync(process.execPath, ['--input-type=module', '-e',
    'process.exitCode = 7; await import(process.argv[1])', script, project, 'local'], { cwd: project, encoding: 'utf8' });
  assert.equal(result.status, 7, result.stderr);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, '');
  assert.deepEqual(readdirSync(project, { recursive: true }), before);
  assert.deepEqual(readFileSync(file), source);
});

test('exportable project names survive native inspection without admitting packaged aliases', t => {
  const { project, dir, run } = setup(t);
  const ids = ['reader-'.padEnd(81, 'a'), '2nd-reader'];
  for (const id of ids) {
    writeFileSync(join(dir, `${id}.md`), `---\nname: ${id}\ndescription: Check\n---\nInstructions for ${id}`);
  }
  const { agents, warnings } = run(...ids);
  assert.deepEqual(Object.keys(agents), ids);
  for (const id of ids) {
    assert.ok(agents[id].system.endsWith(`Instructions for ${id}`));
    assert.deepEqual(agents[id].permissions, [
      { action: '*', resource: '*', effect: 'deny' },
      ...['read', 'glob', 'grep'].map(action => ({ action, resource: '*', effect: 'ask' })),
    ]);
  }
  assert.equal(warnings, [...ids.map(id => `${id}: inherited tools narrowed to local discovery`), review].join('\n'));
  // process-proof: the entry must emit the complete ordered JSON and route both roles' warnings to stderr.
  const result = spawnSync(process.execPath, [script, project, ...ids], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, `${JSON.stringify({ agents }, null, 2)}\n`);
  assert.equal(result.stderr, `${warnings}\n`);
  const exported = JSON.parse(result.stdout).agents;
  const live = [...ids, 'local_role', 'architect', 'aidrian-architect', 'constructor', 'build']
    .map(id => ({ ...(exported[id] ?? exported[ids[0]]), hidden: false, id }));
  assert.deepEqual(nativeRoles(live, readCatalog()).map(role => role.id), [...ids, 'local_role']);
});

test('a nondefault permission mode on the second role leaves CLI stdout empty', t => {
  const { project, dir, run } = setup(t);
  writeFileSync(join(dir, 'other.md'), '---\nname: other\ndescription: Check\npermissionMode: plan\n---\nInstructions');
  assert.throws(() => run('local', 'other'), /other: permissionMode "plan" has no OpenCode equivalent/);
  // process-proof: a late refusal must exit 1 without leaking even the first valid definition to stdout.
  const result = spawnSync(process.execPath, [script, project, 'local', 'other'], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^local: .*no skill preload\nother: permissionMode "plan" has no OpenCode equivalent\n$/);
});

test('rejects invalid and reserved IDs before lookup', t => {
  const { run } = setup(t);
  assert.throws(() => run(), /distinct/);
  for (const id of ['local_role', 'Local', 'aidrian-local', 'build', 'plan', 'general', 'explore', 'compaction', 'title', 'summary',
    'main', 'aidrian', 'coordinator', 'orchestrator', 'constructor']) {
    assert.throws(() => run(id), /Invalid or reserved/);
  }
});

test('duplicate, missing, mismatched and oversized selections never emit partial JSON', t => {
  const { dir, run } = setup(t);
  assert.throws(() => run('local', 'local'), /distinct/);
  assert.throws(() => run('local', 'other'), /missing other.md/);
  const file = join(dir, 'other.md');
  const text = '---\nname: other\ndescription: Check\n---\nInstructions';
  writeFileSync(file, text.replace('other', 'different'));
  // The verdict on a source is the plugin's own (acceptDefinition), so both readers refuse it in the same words.
  assert.throws(() => run('local', 'other'), /other: its frontmatter name "different" is not "other", its file name/);
  writeFileSync(file, text.padEnd(65_536));
  assert.ok(run('local', 'other').agents.other.system.endsWith('Instructions'));
  writeFileSync(file, text.padEnd(65_537));
  assert.throws(() => run('local', 'other'), /larger than/);
});

test('invalid frontmatter and YAML warnings fail without source excerpts', t => {
  const { dir, run } = setup(t);
  for (const field of ['extra: [private', 'extra: !private value', 'extra: { [private]: value }']) {
    writeFileSync(join(dir, 'local.md'), `---\nname: local\ndescription: Check\n${field}\n---\nInstructions`);
    assert.throws(() => run('local'), { message: 'Invalid project agent frontmatter' });
  }
});

test('rejects linked directories and files even when their targets are valid', t => {
  for (const part of ['.claude', PROJECT_AGENTS, `${PROJECT_AGENTS}/local.md`]) {
    const { project, run } = setup(t);
    const path = join(project, part);
    const target = `${path}-target`;
    renameSync(path, target);
    symlinkSync(target, path);
    assert.throws(() => run('local'), /unlinked/);
  }
  const { dir, run } = setup(t);
  linkSync(join(dir, 'local.md'), join(dir, 'alias.md'));
  assert.throws(() => run('local'), /unlinked/);
});

test('exclusions also close shell and delegation; unsupported tools are reported', t => {
  const { agents, warnings } = setup(t, 'tools: Read, Edit, Write, Bash, Agent, Unknown\ndisallowedTools: [Edit]').run('local');
  assert.match(warnings, /not mapped: Unknown/);
  assert.ok(warnings.endsWith(review), warnings);
  // R5-13: whoever exports by hand needs the second line too, not the permission line alone. Its wording is pinned
  // once, in test/opencode-agent-files.test.mjs; what this holds is that the exporter prints it.
  assert.ok(warnings.endsWith(ATTENDED_CAVEAT), warnings);
  assert.deepEqual(Object.keys(agents), ['local']);
  assert.equal(agents.local.mode, 'subagent');
  assert.match(agents.local.system, /sample:guide.*\n\nKeep this\.\n---\nAnd this\.$/);
  assert.deepEqual(agents.local.permissions, [
    { action: '*', resource: '*', effect: 'deny' },
    { action: 'read', resource: '*', effect: 'ask' },
  ]);
});

test('editing does not imply delegation and missing tools narrow to discovery', t => {
  for (const [fields, expected] of [
    ['tools: [Edit, Write, Bash, Agent]\ndisallowedTools: Agent', ['edit', 'shell']],
    ['disallowedTools: [Read]', ['glob', 'grep']],
  ]) {
    const { permissions } = setup(t, fields).run('local').agents.local;
    assert.deepEqual(permissions, [
      { action: '*', resource: '*', effect: 'deny' },
      ...expected.map(action => ({ action, resource: '*', effect: 'ask' })),
    ]);
  }
});

// R1-4: the server diagnostic is the only reason this exporter reads an OpenCode config at all, so a role that grants
// no MCP tool must not depend on one: before these rules a role's export depended on its source alone, and a malformed
// `opencode.jsonc` blocked neither it nor the structural comparison, which reads root `opencode.json` for the native
// entry. A role that does carry an MCP rule needs the answer, so for that one the unreadable config refuses the export.
test('only a role carrying an MCP rule depends on the project OpenCode config', t => {
  const { project, dir, run } = setup(t);
  mkdirSync(join(project, '.opencode'), { recursive: true });
  writeFileSync(join(project, '.opencode/opencode.jsonc'), '{ "mcp": { "servers": { "supabase": ');
  assert.deepEqual(Object.keys(run('local').agents), ['local'], 'a role granting nothing MCP reads no config');
  writeFileSync(join(dir, 'tracker.md'), '---\nname: tracker\ndescription: Check\ntools: [Read, mcp__supabase__execute_sql]\n---\nInstructions');
  assert.throws(() => run('tracker'), /\.opencode\/opencode\.jsonc: invalid JSON/);
  // With the config readable, the role exports and names the server the project does not declare.
  writeFileSync(join(project, '.opencode/opencode.jsonc'), '{ "mcp": { "servers": { "supabase": { "type": "local", "command": ["true"] } } } }');
  const { agents, warnings } = run('tracker');
  assert.deepEqual(agents.tracker.permissions, [
    { action: '*', resource: '*', effect: 'deny' },
    { action: 'read', resource: '*', effect: 'ask' },
    { action: 'supabase_execute_sql', resource: '*', effect: 'ask' },
  ]);
  assert.doesNotMatch(warnings, /not configured/);
});

// F6: the comment said the inventory is read once, and the exporter read it once per role -- N roles statting and
// parsing the same four config files N times. The reader is a parameter because that is the only way to hold the claim:
// an ESM named import of `node:fs` inside the reader cannot be patched from a test, so counting calls needs a seam.
// The comparison memoises the same way, through the same reader.
test('the project inventory is read once per run, not once per role', t => {
  const { project, dir } = setup(t, 'tools: [Read, mcp__supabase__execute_sql]');
  for (const id of ['second', 'third']) {
    writeFileSync(join(dir, `${id}.md`), `---\nname: ${id}\ndescription: Check\ntools: [Read, mcp__supabase__execute_sql]\n---\nInstructions`);
  }
  let reads = 0;
  const read = (root) => { reads += 1; return declaredServers(root); };
  const { agents } = projectSpecialists(project, ['local', 'second', 'third'], () => {}, read);
  assert.deepEqual(Object.keys(agents), ['local', 'second', 'third']);
  assert.equal(reads, 1, 'three roles, one inventory read');
  // A run whose roles carry no MCP rule reads nothing at all, as before.
  let none = 0;
  writeFileSync(join(dir, 'plain.md'), '---\nname: plain\ndescription: Check\ntools: [Read]\n---\nInstructions');
  projectSpecialists(project, ['plain'], () => {}, (root) => { none += 1; return declaredServers(root); });
  assert.equal(none, 0);
});

test('scoped exclusions fail without a snippet', t => {
  const { run } = setup(t, 'tools: [Read]\ndisallowedTools: Read(private/**)');
  assert.throws(() => run('local'), error => /scoped/.test(error.message) && !error.message.includes('private'));
});

test('every prompt requires reporting unresolved work independently of skill loading', t => {
  for (const [skills, fields, load] of [
    ['', 'tools: Read', false],
    ['sample:guide', 'tools: Read', false],
    ['aidrian:knowledge', 'disallowedTools: Skill', false],
    ['aidrian:knowledge', 'tools: Read', true],
  ]) {
    const { system } = setup(t, fields, skills).run('local').agents.local;
    assert.match(system, /Report unavailable skills and unsupported checks as unresolved\./);
    assert.equal(system.includes('Load these skills by ID'), load);
    assert.ok(system.endsWith('\n\nKeep this.\n---\nAnd this.'));
  }
});

test('reviewer asks only for exact declared skills, not shell, delegation or editing', t => {
  const { agents, warnings } = setup(t, 'tools: [Read, Bash, Agent, LSP]\ndisallowedTools: [Edit, Write]',
    'aidrian:knowledge, knowledge, local-guide, sample:guide, aidrian:unknown').run('local');
  assert.match(warnings, /unresolved skill: sample:guide/);
  assert.match(warnings, /unresolved skill: aidrian:unknown/);
  assert.match(warnings, /Bash \(dependent checks unresolved\)/);
  const { permissions, system } = agents.local;
  assert.match(system, /Load these skills by ID before starting: knowledge, local-guide/);
  assert.deepEqual(permissions, [
    { action: '*', resource: '*', effect: 'deny' },
    { action: 'read', resource: '*', effect: 'ask' },
    { action: 'skill', resource: 'knowledge', effect: 'ask' },
    { action: 'skill', resource: 'local-guide', effect: 'ask' },
  ]);
});

test('explicit Skill exclusion wins and an editor keeps its existing Skill scope', t => {
  for (const fields of ['tools: [Read, Skill]\ndisallowedTools: Skill', 'disallowedTools: [Skill]']) {
    const { agents, warnings } = setup(t, fields, 'aidrian:knowledge').run('local');
    assert.match(warnings, /Skill excluded/);
    const { permissions, system } = agents.local;
    assert.ok(!permissions.some(rule => rule.action === 'skill'));
    assert.doesNotMatch(system, /Load these skills/);
  }
  const result = setup(t, 'tools: [Edit, Write, Skill]', 'aidrian:knowledge').run('local');
  assert.deepEqual(result.agents.local.permissions, [
    { action: '*', resource: '*', effect: 'deny' },
    { action: 'edit', resource: '*', effect: 'ask' },
    { action: 'skill', resource: '*', effect: 'ask' },
  ]);
  const { run } = setup(t, 'tools: Read', '"local-*"');
  assert.throws(() => run('local'), /skill IDs/);
});
