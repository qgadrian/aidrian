import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installFixture, installed, primaryRequests, setupEnv, verify, verifyRemoval } from '../scripts/opencode-agent-setup-proof.mjs';

test('public setup CLI stays in the fixture and removes only unedited roles', t => {
  const dir = mkdtempSync(join(tmpdir(), 'managed-roles-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const previous = process.env.OPENCODE_CONFIG_CONTENT;
  t.after(() => {
    if (previous === undefined) delete process.env.OPENCODE_CONFIG_CONTENT;
    else process.env.OPENCODE_CONFIG_CONTENT = previous;
  });
  process.env.OPENCODE_CONFIG_CONTENT = '{}';
  assert.deepEqual(setupEnv(dir), {
    HOME: dir, TMPDIR: dir, XDG_CONFIG_HOME: join(dir, 'config'),
    XDG_CACHE_HOME: join(dir, 'cache'), XDG_STATE_HOME: join(dir, 'state'), XDG_DATA_HOME: join(dir, 'data'),
  });
  const remove = installFixture(dir);
  const folder = join(dir, 'config/opencode/agents');
  const path = join(folder, 'aidrian-explorer.md');
  const before = readFileSync(path, 'utf8');
  // The two roles it names, and the roles the coordinator dispatches, among them the issue writer.
  assert.ok(installed.includes('aidrian-agent-issue-writer'));
  assert.deepEqual(readdirSync(folder).sort(), installed.map(id => `${id}.md`).sort());
  remove();
  assert.deepEqual(readdirSync(folder), ['aidrian-explorer.md']);
  assert.equal(readFileSync(path, 'utf8'), `${before}\nFixture edit.\n`);
});

test('only a confirmed title request can repeat the root prompt without instructions', () => {
  const agent = 'aidrian-coordinator';
  const request = { id: agent, model: 'parent', instructions: false };
  const rows = [{ ...request, key: 'title' }, { ...request, key: 'root' }];
  const kinds = [{ key: 'root', kind: 'primary', agent }, { key: 'title', kind: 'title', agent }];
  assert.deepEqual(primaryRequests(rows, kinds), [request]);
  assert.throws(() => primaryRequests(rows, kinds.slice(0, 1)), assert.AssertionError);
  assert.throws(() => primaryRequests(rows, [...kinds, kinds[0]]), assert.AssertionError);
  kinds[0].agent = 'build';
  assert.throws(() => primaryRequests(rows, kinds), assert.AssertionError);
});
import { agentSnippet } from '../plugins/aidrian/opencode/agent-export.mjs';

test('fresh discovery after removal requires only the explorer with its edited system prompt', () => {
  const id = 'aidrian-explorer';
  const original = { id, ...agentSnippet([id]).agents[id] };
  const edited = { ...original, system: `${original.system}\n\nFixture edit.` };
  verifyRemoval([edited]);
  for (const agents of [[], [original], [edited, { id: 'aidrian-coordinator' }],
    [{ ...edited, system: 'Fixture edit.' }]]) {
    assert.throws(() => verifyRemoval(agents), assert.AssertionError);
  }
});

test('managed native proof detects changed roles, inheritance failures and revived disables', () => {
  const catalog = agentSnippet(['aidrian-orchestrator', 'aidrian-explorer']).agents;
  const agents = [
    { ...catalog['aidrian-orchestrator'], id: 'aidrian-coordinator', mode: 'primary' },
    { ...catalog['aidrian-explorer'], id: 'aidrian-explorer' },
  ];
  const requests = agents.map(({ id }) => ({ id, model: 'parent', instructions: true }));
  const listed = agents.map(({ id }) => id);
  verify(agents, requests, false, listed);
  verify(agents.slice(0, 1), requests.slice(0, 1), true, listed);
  // The install writes the roles the coordinator dispatches, so a host listing only the two fails the default check.
  assert.throws(() => verify(agents, requests, false), assert.AssertionError);
  assert.throws(() => verify(agents, requests.slice(0, 1), true, listed), assert.AssertionError);
  for (const patch of [{ system: 'changed' }, { mode: 'subagent' }, { model: 'parent' }]) {
    assert.throws(() => verify([{ ...agents[0], ...patch }, agents[1]], requests, false, listed), assert.AssertionError);
  }
  for (const patch of [{ model: 'probe' }, { instructions: false }]) {
    assert.throws(() => verify(agents, [requests[0], { ...requests[1], ...patch }], false, listed), assert.AssertionError);
  }
  agents[1].permissions.push({ action: '*', resource: '*', effect: 'allow' });
  assert.throws(() => verify(agents, requests, false, listed), assert.AssertionError);
});
