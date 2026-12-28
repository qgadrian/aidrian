import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parse } from 'yaml';
import { projectSpecialists } from '../scripts/opencode-project-specialists.mjs';
import { compareProject } from '../scripts/opencode-specialist-comparison.mjs';

function fixture(t, ids = ['local-reviewer']) {
  const project = mkdtempSync(join(tmpdir(), 'compare-'));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const dir = join(project, '.claude/agents');
  mkdirSync(dir, { recursive: true });
  const file = join(project, 'opencode.json');
  const agents = {};
  for (const id of ids) {
    const edit = id === 'translation-editor';
    const tools = edit ? 'Read, Edit, Write' : 'Read';
    writeFileSync(join(dir, `${id}.md`), `---
name: ${id}
description: private role
tools: ${tools}
disallowedTools: Bash
skills: [aidrian:knowledge]
---
private instructions`);
    agents[id] = {
      mode: 'subagent', description: 'private role',
      system: 'Report unavailable skills and unsupported checks as unresolved.\r\nLoad these skills by ID before starting: knowledge.\r\nSource skills (not preloaded): aidrian:knowledge.\r\n\r\nprivate instructions',
      // `ask`, as the generated policy writes for everything it grants: a native `allow` for the same action acts with
      // no approval where the generated role stops for one, and the case below holds that it is reported as wider.
      permissions: [{ effect: 'deny', action: '*', resource: '*' },
        { effect: 'ask', action: edit ? 'edit' : 'read', resource: 'private/path' }],
    };
  }
  function run(raw = JSON.stringify({ agents }), selected = ids) {
    writeFileSync(file, raw);
    const result = compareProject(project, ...selected);
    assert.doesNotMatch(result.stdout + result.stderr, /private|system"|resource"/);
    assert.equal(readFileSync(file, 'utf8'), raw);
    return result;
  }
  return { run, project, file, agents, entry: agents[ids[0]], source: join(dir, `${ids[0]}.md`) };
}

function rejected(result) {
  assert.equal(result.status, 1, result.stdout);
  assert.equal(result.stdout, '');
}

test('comparison retains digit-leading and long project IDs', t => {
  const ids = ['7-reviewer', 'editor-' + 'a'.repeat(80)];
  const { run, project } = fixture(t, ids);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).reports.map(role => role.id), ids);
  // process-proof: Verify positional arguments, successful exit and exact JSON stream from the standalone CLI.
  const cli = spawnSync(process.execPath, ['scripts/opencode-project-compare.mjs', project, ...ids], { encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(cli.stdout, result.stdout);
  assert.equal(cli.stderr, '');
  rejected(fixture(t, ['native_only']).run());
});

test('structural report preserves role order, redacts scopes and tracks independent changes', t => {
  const ids = ['local-reviewer', 'translation-editor'];
  const { run, project, entry, source } = fixture(t, ids);
  function reports() {
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    const output = JSON.parse(result.stdout);
    assert.match(output.result, /Structural match only/);
    return output.reports;
  }
  const initial = reports();
  assert.deepEqual(reports(), initial);
  assert.deepEqual(initial.map(role => role.id), ids);
  assert.deepEqual(initial[0].mapped, ['knowledge']);
  assert.deepEqual(initial[0].excluded, ['Bash']);
  assert.equal(initial[1].permissions, 'deny * → ask edit (scoped)');
  entry.permissions.reverse();
  const [changed] = reports();
  assert.notEqual(changed.native, initial[0].native);
  assert.equal(changed.source, initial[0].source);
  writeFileSync(source, readFileSync(source, 'utf8').replace('private instructions', 'private change'));
  rejected(run());
  entry.system = entry.system.replace('private instructions', 'private change');
  const [both] = reports();
  assert.notEqual(both.native, changed.native);
  assert.notEqual(both.source, changed.source);
  assert.deepEqual(readdirSync(project).sort(), ['.claude', 'opencode.json']);
});

test('reject decoded substitutions only in selected definitions without expanding them', t => {
  const { run, agents, source, entry } = fixture(t);
  agents.unselected = { system: '{env:private}' };
  assert.equal(run().status, 0);
  const original = readFileSync(source, 'utf8');
  const system = entry.system;
  for (const token of ['{env:private}', '{file:private}']) {
    writeFileSync(source, original + token);
    entry.system = system + token;
    rejected(run());
    writeFileSync(source, original);
    entry.system = system;
    entry.permissions[1].resource = `prefix/${token}/suffix`;
    rejected(run(JSON.stringify({ agents }).replaceAll('{file:', '\\u007bfile:').replaceAll('{env:', '\\u007benv:')));
    entry.permissions[1].resource = 'private/path';
  }
});

test('both commands reject unsafe YAML without echoing parser or conversion diagnostics', t => {
  const { project, run, source } = fixture(t);
  const original = readFileSync(source, 'utf8');
  for (const field of ['[private]: value', 'extra: { [private]: value }', 'extra: !private value', 'extra: [private']) {
    writeFileSync(source, original.replace('tools: Read', `tools: Read\n${field}`));
    const result = run();
    rejected(result);
    assert.doesNotMatch(result.stderr, /Warning|YAML/);
    // process-proof: Check comparison exit and final stderr for YAML warnings emitted after the command returns.
    const cli = spawnSync(process.execPath, ['scripts/opencode-project-compare.mjs', project, 'local-reviewer'], { encoding: 'utf8' });
    rejected(cli);
    assert.equal(cli.stderr, result.stderr);
    // process-proof: Catch deferred Node warnings on exporter stderr even after the CLI has rejected the source.
    const exported = spawnSync(process.execPath, ['scripts/opencode-project-specialists.mjs', project, 'local-reviewer'], { encoding: 'utf8' });
    rejected(exported);
    assert.doesNotMatch(exported.stdout + exported.stderr, /private|Warning|YAML/);
  }
});

// **The whole of the project's root `opencode.json` goes through a parser, so an inherited debug switch puts that file
// on this command's stdout.** `LOG_TOKENS` makes the parser `console.log` every lexical token of what it is handed and
// `LOG_STREAM` makes the composer `console.dir` the token tree, both to stdout; neither is anything a session sets,
// both are inherited from an exported shell variable or a parent process, and **both count `0` as on**, because
// `process.env` holds strings and `'0'` is truthy. `logLevel: 'error'` holds the parser's *warnings* and says nothing
// about either switch. What this parse is handed is not a definition but the config file whole -- an MCP server's
// environment among it, which can hold a credential -- and the stdout it lands in is the JSON report a caller parses,
// on a run that refuses the selected role as much as on one that passes it. Measured before the fix: with
// `LOG_TOKENS=0`, a fixture's `sk-SECRET` MCP token was on this command's stdout and the report no longer parsed. The
// guard the readers of a definition use is applied there too (lib/yaml.mjs withoutParserLogging).
//
// The command's **own** stdout is read, from a real run with the switches in its environment, and the control below is
// the same parse of the same text without the guard: a row that captured nothing fails on the control first.
test('an inherited LOG_TOKENS or LOG_STREAM puts no project configuration on the comparison`s stdout', t => {
  const { run, project, file, agents } = fixture(t);
  const secret = 's3cr3t-vault-token';
  const raw = JSON.stringify({ agents, mcp: { servers: { vault: { type: 'local', command: ['vault'], environment: { TOKEN: secret } } } } });
  assert.equal(run(raw).status, 0, 'the fixture must compare cleanly, or the rows below say nothing about its stdout');

  for (const name of ['LOG_TOKENS', 'LOG_STREAM']) {
    for (const value of ['1', '0']) {
      // process-proof: what this command writes to stdout under a switch in its environment is the exposure, and only running it shows it.
      const cli = spawnSync(process.execPath, ['scripts/opencode-project-compare.mjs', project, 'local-reviewer'],
        { encoding: 'utf8', env: { ...process.env, [name]: value } });
      assert.equal(cli.status, 0, cli.stderr);
      assert.doesNotMatch(cli.stdout + cli.stderr, new RegExp(`${secret}|private|vault`, 'u'), `${name}=${value}: the comparison printed the project's configuration`);
      assert.deepEqual(JSON.parse(cli.stdout).reports.map(role => role.id), ['local-reviewer'], `${name}=${value}: its report is no longer the JSON a caller parses`);
    }
  }

  // The control: the same text, the same options, the same switch, without the guard.
  const written = [];
  const original = process.stdout.write;
  process.env.LOG_TOKENS = '0';
  t.after(() => delete process.env.LOG_TOKENS);
  process.stdout.write = chunk => (written.push(String(chunk)), true);
  try {
    parse(readFileSync(file, 'utf8'), { schema: 'json', logLevel: 'error' });
  } finally {
    process.stdout.write = original;
  }
  assert.match(written.join(''), new RegExp(secret, 'u'),
    'the unguarded parse printed no configuration, so the rows above capture nothing and prove nothing');
});

test('ambiguous, unsupported or mismatched native definitions fail closed', t => {
  const { run, entry, agents, file } = fixture(t);
  const json = JSON.stringify({ agents });
  rejected(run(json.replace('"agents"', '"\\u0061gents":{},"agents"')));
  rejected(run(json, ['local-reviewer', 'local-reviewer']));
  rejected(run('{"agents":{}}'));
  rejected(run(json + '// private'));
  for (const patch of [{ hidden: true }, { disabled: true }, { mode: 'primary' }, { system: entry.system + ' ' },
    { description: 'private' }, { permissions: [] }, { permissions: [{}] }, { model: 'private' }]) {
    rejected(run(JSON.stringify({ agents: { 'local-reviewer': { ...entry, ...patch } } })));
  }
  renameSync(file, file + '.old');
  symlinkSync(file + '.old', file);
  rejected(run());
});

test('reject reserved and packaged IDs, linked sources, YAML warnings and unsupported semantics', t => {
  for (const id of ['build', 'agent-issue-writer']) rejected(fixture(t, [id]).run());
  const { source, run } = fixture(t);
  const text = readFileSync(source, 'utf8');
  for (const replacement of ['tools: Unknown', 'tools: Read\nhooks: private', 'tools: Read\nmcpServers: private', 'tools: !private Read',
    'tools: Read\ntools: Read', 'tools: Read\npermissionMode: acceptEdits']) {
    writeFileSync(source, text.replace('tools: Read', replacement));
    rejected(run());
  }
  writeFileSync(source, text.replace('aidrian:knowledge', 'unknown:guide'));
  assert.match(run().stderr, /unresolved skill: unknown:guide/);
  writeFileSync(source + '.old', text);
  rmSync(source);
  symlinkSync(source + '.old', source);
  rejected(run());
});

function exported(t, fields, change = () => {}) {
  const { run, source, project } = fixture(t);
  writeFileSync(source, `---\nname: local-reviewer\ndescription: private role\n${fields}\n---\nprivate instructions`);
  const { agents } = projectSpecialists(project, ['local-reviewer'], () => {});
  change(agents['local-reviewer'], source);
  return run(JSON.stringify({ agents }));
}

test('an unedited export passes and names what does not carry over', t => {
  const result = exported(t, 'tools: Read, Bash, LSP\ndisallowedTools: NotebookEdit\nmodel: opus\neffort: high\ncolor: red');
  assert.equal(result.status, 0, result.stderr);
  const [role] = JSON.parse(result.stdout).reports;
  assert.deepEqual(role.notCarried, ['model', 'effort', 'color']);
  assert.deepEqual(role.notExported, ['Bash', 'LSP']);
  assert.deepEqual(role.excluded, ['NotebookEdit']);
  assert.equal(role.prompt, 'exported text');
});

// A declared skill is the one widening the generated policy allows, and it allows it as `ask`: a native `allow` for
// the same skill loads it with no approval where the generated role asks for one. The comparison dropped the warning
// that said so, and then accepted either effect, so the report said "structural match" for the wider role.
test('a declared skill widens the tools list in the report, and only as an ask', t => {
  const declared = 'tools: Read\nskills: [aidrian:knowledge]';
  const skillRule = (effect) => (entry) => entry.permissions.push({ action: 'skill', effect, resource: 'knowledge' });
  const asked = exported(t, declared, skillRule('ask'));
  assert.equal(asked.status, 0, asked.stderr);
  const [role] = JSON.parse(asked.stdout).reports;
  assert.deepEqual(role.widened, ['knowledge'], 'the report names what the source`s own tools list did not ask for');
  assert.deepEqual(role.mapped, ['knowledge']);

  const allowed = exported(t, declared, skillRule('allow'));
  rejected(allowed);
  assert.match(allowed.stderr, /permission wider than the source: skill/);
  // A source that asked for Skill itself widens nothing, and the report says so.
  const general = exported(t, 'tools: Read, Skill\nskills: [aidrian:knowledge]', skillRule('ask'));
  assert.equal(general.status, 0, general.stderr);
  assert.deepEqual(JSON.parse(general.stdout).reports[0].widened, []);
});

// The effect decides for every action, not for skills alone: the generated policy asks for everything it grants, so a
// native `allow` is wider whatever the action and however narrow its resource.
test('a native allow is wider than the ask the mapping writes, for any granted action', t => {
  const allow = (action, resource = '*') => entry => entry.permissions.push({ action, effect: 'allow', resource });
  for (const [fields, action] of [['tools: Read', 'read'], ['tools: Read, Write, Edit', 'edit'],
    ['tools: Read, Write, Edit, Bash', 'shell'], ['tools: Read, Glob', 'glob']]) {
    const result = exported(t, fields, allow(action));
    rejected(result);
    assert.match(result.stderr, new RegExp(`permission wider than the source: ${action}`), `${fields} + allow ${action}`);
  }
  // A narrow resource does not make an allow narrower than an ask: the role still acts without being asked.
  const scoped = exported(t, 'tools: Read', allow('read', 'private/path'));
  rejected(scoped);
  assert.match(scoped.stderr, /permission wider than the source: read/);
  // The same rule as an ask is the policy's own effect, and passes.
  assert.equal(exported(t, 'tools: Read', entry => entry.permissions.push({ action: 'read', effect: 'ask', resource: 'private/path' })).status, 0);
});

test('a rule added by hand passes only for a tool the source grants', t => {
  const add = (action, effect = 'ask', resource = '*') => entry => entry.permissions.push({ action, effect, resource });
  // A shell is granted by Bash with both Write and Edit, and by nothing less: OpenCode's edit rule covers whole-file
  // writes, so the mapping asks for no shell without them, and what the source grants is read back out of that very
  // mapping. Held here because this is the gate that would otherwise pass a hand-added shell rule for a source whose
  // own tools never opened one.
  const shellSource = 'tools: Read, Write, Edit, Bash';
  const passes = [[shellSource, add('shell', 'ask', 'git diff *')], [shellSource, add('bash')],
    ['tools: Read', add('edit', 'deny')], ['tools: Read', add('external_directory')]];
  for (const [fields, change] of passes) assert.equal(exported(t, fields, change).status, 0, fields);
  for (const [fields, action] of [['tools: Read', 'shell'], ['tools: Read, Bash', 'shell'], ['tools: Read, Bash', 'bash'],
    ['tools: Read, Write, Bash', 'shell'], ['tools: Read, Agent', 'subagent'],
    ['tools: Read, Edit', 'edit'], ['tools: Read, Write', 'write'], ['tools: Read', '*'], ['tools: Read', 'skill']]) {
    const result = exported(t, fields, add(action));
    rejected(result);
    assert.match(result.stderr, /wider than the source/, `${fields} + ${action}`);
  }
  // An MCP tool's rule carries under the action OpenCode asks that tool by, so a native entry may carry that very rule.
  // The gate reads it like any other: only for a tool the source grants, and only as the `ask` the export writes.
  const mcp = exported(t, 'tools: Read, mcp__tracker__read', add('tracker_read'));
  assert.equal(mcp.status, 0, mcp.stderr);
  const [carried] = JSON.parse(mcp.stdout).reports;
  assert.deepEqual(carried.notExported, [], 'a carried MCP tool is not reported as left out');
  assert.deepEqual(carried.unconfigured, ['tracker'], 'the server the project does not declare is still reported');
  // R1-5: `nativeRoles` renders every MCP action as `other`, so the report has to name which rule the entry kept. The
  // entry here is the export plus a hand-added copy of its own rule, so both are named.
  assert.deepEqual(carried.mcp, ['ask tracker_read', 'ask tracker_read']);
  assert.match(carried.permissions, /other/u, 'the rendered summary still says only `other`');
  // Two MCP tools granted and one rule kept: the report says which, where `requested` and `permissions` cannot.
  const drop = action => entry => { entry.permissions = entry.permissions.filter(rule => rule.action !== action); };
  const two = exported(t, 'tools: Read, mcp__tracker__read, mcp__tracker__list', drop('tracker_read'));
  assert.equal(two.status, 0, two.stderr);
  const [kept] = JSON.parse(two.stdout).reports;
  assert.deepEqual(kept.mcp, ['ask tracker_list']);
  assert.deepEqual(kept.requested, ['Read', 'mcp__tracker__read', 'mcp__tracker__list'],
    'the source names both tools, so only `mcp` says which rule survived');
  const other = exported(t, 'tools: Read, mcp__tracker__read, mcp__tracker__list', drop('tracker_list'));
  assert.deepEqual(JSON.parse(other.stdout).reports[0].mcp, ['ask tracker_read']);
  // A scoped resource is redacted there as it is in the rendered rules.
  const narrow = entry => { entry.permissions = entry.permissions.map(rule => (rule.action === 'tracker_read' ? { ...rule, resource: 'private/path' } : rule)); };
  const scoped = exported(t, 'tools: Read, mcp__tracker__read', narrow);
  assert.equal(scoped.status, 0, scoped.stderr);
  assert.deepEqual(JSON.parse(scoped.stdout).reports[0].mcp, ['ask tracker_read (scoped)']);
  assert.match(exported(t, 'tools: Read', add('tracker_read')).stderr, /unsupported permission action/);
  assert.match(exported(t, 'tools: Read, mcp__tracker__read', add('tracker_write')).stderr, /unsupported permission action/);
  assert.match(exported(t, 'tools: Read, mcp__tracker__read', add('tracker_read', 'allow')).stderr, /wider than the source/);
});

// R2-8: the shared mapping refuses a rule with a reason, and the config reader names the file it could not read. Both
// used to arrive as "invalid, reserved or missing source", which leaves an operator with a valid source no indication
// that a second declared server or an unreadable config stopped the comparison. Sync and export name both already.
test('a refused MCP rule and an unreadable config say which, where other failures stay generalized', t => {
  // A second server the project declares, which the source never named: the reason names the rule and that server.
  const config = (project, name, text) => {
    mkdirSync(join(project, '.opencode'), { recursive: true });
    writeFileSync(join(project, '.opencode', name), text);
  };
  const second = fixture(t);
  writeFileSync(second.source, '---\nname: local-reviewer\ndescription: private role\ntools: [Read, mcp__team__docs_read]\n---\nprivate instructions');
  config(second.project, 'opencode.json', JSON.stringify({
    mcp: { servers: { team: { type: 'local', command: ['true'] }, team_docs: { type: 'local', command: ['true'] } } },
  }));
  const collided = second.run(JSON.stringify({ agents: {} }));
  rejected(collided);
  assert.match(collided.stderr, /local-reviewer: "?mcp__team__docs_read"?: OpenCode would read its rule as the action "team_docs_read", which names a tool of "?team_docs"? as well, an MCP server this project declares/u);
  assert.doesNotMatch(collided.stderr, /invalid, reserved or missing source/u);

  // A config file the reader cannot read, for a role that carries an MCP rule: the reason names the file.
  const unreadable = fixture(t);
  writeFileSync(unreadable.source, '---\nname: local-reviewer\ndescription: private role\ntools: [Read, mcp__team__docs_read]\n---\nprivate instructions');
  config(unreadable.project, 'opencode.jsonc', '{ "mcp": { "servers": ');
  const broken = unreadable.run(JSON.stringify({ agents: {} }));
  rejected(broken);
  assert.match(broken.stderr, /^local-reviewer: \.opencode\/opencode\.jsonc: invalid JSON, so whether it defines a role of the same name is unknown\n$/u);

  // Every other failure stays generalized: a reserved ID says nothing about the source it came from.
  const reserved = fixture(t);
  assert.match(reserved.run(JSON.stringify({ agents: {} }), ['coordinator']).stderr, /invalid, reserved or missing source/u);

  // R3-9: the reason names the rule, and a refused rule is where a name can hold a path. The comparison redacts scopes
  // everywhere else, and this line is no exception: the value is gone before it is printed.
  const scoped = fixture(t);
  writeFileSync(scoped.source, '---\nname: local-reviewer\ndescription: private role\ntools: [Read, "mcp__files__read(/private/customer/*)"]\n---\nprivate instructions');
  const leaked = scoped.run(JSON.stringify({ agents: {} }));
  rejected(leaked);
  assert.match(leaked.stderr, /^local-reviewer: "mcp__files__read\(\.\.\.\)": an MCP rule carries no pattern in parentheses[^\n]*\n$/u);
  assert.doesNotMatch(leaked.stderr, /customer/u);
});

// R9-24: reading the inventory once per run is right; resolving it before a role needs it is not. A role granting
// `Read` alone touches no MCP rule, so an unreadable or malformed extra OpenCode config must not fail its comparison --
// the exporter does not read one for such a role, and the guide says so. The memoised callback is passed, so the read
// still happens once per run and only where a surviving MCP grant needs the answer.
test('a role with no MCP grant compares without reading an extra OpenCode config', t => {
  const config = (project, name, text) => {
    mkdirSync(join(project, '.opencode'), { recursive: true });
    writeFileSync(join(project, '.opencode', name), text);
  };
  const plain = fixture(t);
  config(plain.project, 'opencode.jsonc', '{ "mcp": { "servers": ');
  const result = plain.run();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).reports.map(role => role.id), ['local-reviewer']);

  // The same unreadable file does stop a role whose rule needs the inventory, which is the half that must not move.
  const mcp = fixture(t);
  writeFileSync(mcp.source, '---\nname: local-reviewer\ndescription: private role\ntools: [Read, mcp__tracker__read]\n---\nprivate instructions');
  config(mcp.project, 'opencode.jsonc', '{ "mcp": { "servers": ');
  const stopped = mcp.run(JSON.stringify({ agents: {} }));
  rejected(stopped);
  assert.match(stopped.stderr, /\.opencode\/opencode\.jsonc: invalid JSON/u);
});

test('a prompt may only reference the whole source file of its own role', t => {
  const refer = system => entry => { entry.system = system; };
  for (const path of ['./.claude/agents/local-reviewer.md', '.claude/agents/local-reviewer.md']) {
    const result = exported(t, 'tools: Read', refer(`{file:${path}}`));
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).reports[0].prompt, 'source file');
  }
  for (const system of ['{file:./.claude/agents/other.md}', '{file:../local-reviewer.md}', '{file:~/.claude/agents/local-reviewer.md}',
    'Extra {file:./.claude/agents/local-reviewer.md}', '{file:./.claude/agents/local-reviewer.md} ', '{env:private}', '{file:}']) {
    rejected(exported(t, 'tools: Read', refer(system)));
  }
  // The source text itself can hold a placeholder, which nothing here has checked the host for.
  rejected(exported(t, 'tools: Read', (entry, source) => {
    writeFileSync(source, `${readFileSync(source, 'utf8')} {env:private}`);
    refer('{file:./.claude/agents/local-reviewer.md}')(entry);
  }));
});
