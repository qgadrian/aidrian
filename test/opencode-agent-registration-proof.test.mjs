import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { generated, probe } from '../scripts/opencode-agent-registration-proof.mjs';
import { dispatch } from '../scripts/opencode-identity-proof.mjs';

const agent = 'aidrian-explorer';
const definition = generated();

test('the native transform appends restrictions once and leaves existing agents alone', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'registration-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  probe(false).configure(dir, assert.fail);
  assert.equal(existsSync(path.join(dir, '.opencode/agents')), false);
  const plugin = await import(pathToFileURL(path.join(dir, 'server.mjs')));
  let transform;
  await plugin.default.setup({ agent: { transform: fn => { transform = fn; } }, tool: { hook() {} } });
  const base = { action: 'read', resource: '*', effect: 'allow' };
  const agents = new Map();
  const editor = {
    get: id => agents.get(id),
    update(id, fn) {
      assert.equal(id, agent);
      assert.equal(agents.has(id), false);
      const target = { permissions: [base] };
      fn(target);
      agents.set(id, target);
    },
  };
  transform(editor);
  transform(editor);
  assert.deepEqual(agents.get(agent), { ...definition, permissions: [base, ...definition.permissions] });
  const local = { system: 'Existing project instructions', permissions: [base] };
  agents.set(agent, structuredClone(local));
  transform(editor);
  assert.deepEqual(agents.get(agent), local);
});

function evidence(existing, system, result = '1: registration marker') {
  const proof = probe(existing);
  const tools = [{ function: { name: 'read' } }];
  const messages = [{ role: 'system', content: system }];
  proof.observe({ model: 'probe', tools, messages }, { child: true, index: 0 });
  proof.observe({ tools, messages: [...messages, { role: 'tool', content: result }] }, { child: true, index: 1 });
  return proof;
}

for (const existing of [false, true]) {
  const name = existing ? 'project' : 'generated';
  test(`${name} explorer must deliver its own instructions, read result and permissions`, () => {
    const system = existing ? 'Report the project explorer marker.' : definition.system;
    const description = existing ? 'Project explorer' : definition.description;
    const version = '2.6.4';
    const root = { version, sessionID: 'ses_root', id: 'ses_root', tool: 'subagent', agent: 'build', input: { ...dispatch, agent } };
    const child = { version, sessionID: 'ses_child', id: 'ses_child', parentID: root.id, tool: 'read', agent,
      input: { path: 'marker.txt' }, description, mode: 'subagent',
      allowed: { read: true, shell: existing, subagent: existing, edit: existing } };
    const check = (proof, change) => proof.verify(null, [root, { ...child, ...change }]);
    const proof = evidence(existing, system);
    check(proof);
    for (const action of Object.keys(child.allowed)) {
      assert.throws(() => check(proof, { allowed: { ...child.allowed, [action]: !child.allowed[action] } }));
    }
    assert.throws(() => check(proof, { parentID: 'ses_other' }));
    assert.throws(() => check(evidence(existing, 'wrong instructions')));
    assert.throws(() => check(evidence(existing, `${definition.system}\nReport the project explorer marker.`)));
    assert.throws(() => check(evidence(existing, system, 'permission denied')));
  });
}
