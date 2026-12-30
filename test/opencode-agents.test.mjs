import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parse } from 'yaml';
import { agentSettings, compareGenerated, readAgents, readProviders, renderAgents } from '../scripts/build.mjs';

test('every source has a current OpenCode V2 subagent with its prompt and tool restrictions', () => {
  const agents = readAgents();
  const providers = readProviders({ agents });
  const files = renderAgents('opencode', agents, providers.opencode);
  assert.equal(files.size, agents.length);
  const coordinator = files.get('aidrian-orchestrator.md');
  assert.match(coordinator, /wait for the matching\s+completion notification before dependent work or sign-off/u);
  // Conditioned on the install, as the session's start line is: a configured install answers the merge with the gate,
  // and only an install that published no guards forbids one outright. The unconditional form said the opposite of
  // what the gate does for four rounds while the start line was corrected twice
  // (test/configured-merge.test.mjs holds all four claims of that shape).
  assert.match(coordinator, /Where this install published no session guards, never merge a pull request on OpenCode, even if a local merge skill is\ninstalled/u);
  assert.match(coordinator, /Where it published them, `aidrian pr auto-merge\n--check --json` decides, on every path/u);
  assert.deepEqual(compareGenerated('opencode', files), []);
  for (const agent of agents) {
    const { meta, body, addons } = agent;
    const text = files.get(`aidrian-${meta.name}.md`);
    const fields = parse(text.split('---\n')[1]);
    const denied = agentSettings('claude', agent, providers.claude).disallowedTools;
    const actions = [];
    assert.equal(denied.includes('Bash'), !!meta.deny?.includes('commands'), meta.name);
    assert.equal(denied.includes('Agent'), !!meta.deny?.includes('delegation'), meta.name);
    if (meta.deny?.includes('commands')) actions.push('shell');
    if (meta.deny?.includes('delegation')) actions.push('subagent');
    if (meta.access === 'read-only') actions.push('edit');
    const settings = agentSettings('opencode', agent, providers.opencode);
    const expected = { description: meta.description, mode: 'subagent', ...settings };
    if (actions.length) expected.permissions = [...(settings.permissions ?? []),
      ...actions.map((action) => ({ action, resource: '*', effect: 'deny' }))];
    assert.deepEqual(fields, expected, meta.name);
    assert.ok(text.endsWith([body, addons.opencode].filter(Boolean).join('\n\n') + '\n'));
    for (const skill of meta.skills ?? []) assert.ok(text.includes(`\`${skill}\``));
  }
});

test('OpenCode model overrides and add-ons preserve the final read-only edit denial', () => {
  const source = readAgents().find(({ meta }) => meta.access === 'read-only');
  const agent = { ...source, meta: { ...source.meta, deny: ['delegation', 'commands'] }, addons: { opencode: 'Extra instructions.' } };
  const defaults = { model: 'vendor/model#high', permissions: [{ action: '*', resource: '*', effect: 'allow' }] };
  const [text] = renderAgents('opencode', [agent], { defaults }).values();
  const fields = parse(text.split('---\n')[1]);
  assert.equal(fields.model, defaults.model);
  assert.deepEqual(fields.permissions, [...defaults.permissions,
    ...['shell', 'subagent', 'edit'].map((action) => ({ action, resource: '*', effect: 'deny' }))]);
  const claude = agentSettings('claude', agent, {
    defaults: { disallowedTools: ['CronCreate'] },
    entries: { [agent.meta.name]: { disallowedTools: ['Write', 'Edit', 'NotebookEdit', 'Agent'] } },
  });
  assert.deepEqual(claude.disallowedTools, ['Write', 'Edit', 'NotebookEdit', 'Agent', 'Bash', 'CronCreate']);
  const plain = { ...agent, meta: { ...agent.meta, deny: [] } };
  assert.deepEqual(renderAgents('codex', [agent], {}), renderAgents('codex', [plain], {}));
  assert.ok(text.endsWith(`${source.body}\n\nExtra instructions.\n`));
});

test('OpenCode drift reports missing, edited and obsolete agents', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aidrian-opencode-agents-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const expected = new Map([...renderAgents('opencode')].slice(0, 2));
  const [missing, stale] = expected.keys();
  writeFileSync(path.join(dir, stale), 'edited');
  writeFileSync(path.join(dir, 'obsolete.md'), 'extra');
  const problems = compareGenerated('opencode', expected, dir);
  assert.deepEqual(problems.map((line) => [line.split(' ')[0], path.basename(line)]),
    [['missing', missing], ['stale', stale], ['extra', 'obsolete.md']]);
});
