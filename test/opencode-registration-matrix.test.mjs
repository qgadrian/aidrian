import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { renderAgents } from '../scripts/build.mjs';
import { catalog, verify } from '../scripts/opencode-registration-matrix.mjs';
import { registerAgents } from '../plugins/aidrian/opencode/agents.mjs';

const definitions = catalog();
const base = { action: '*', resource: '*', effect: 'allow' };
const tail = { action: 'browser', resource: '*', effect: 'deny' };

test('registration covers every rendered file once and preserves both sources of existing agents', () => {
  const files = renderAgents('opencode');
  assert.equal(Object.keys(definitions).length, files.size);
  const agents = new Map();
  const editor = {
    get: id => agents.get(id),
    update(id, change) {
      assert.ok(!agents.has(id));
      const target = { permissions: [base] };
      change(target);
      agents.set(id, target);
    },
  };
  const ctx = { agent: { transform: fn => fn(editor) } };
  registerAgents(ctx, {});
  registerAgents(ctx, {});
  for (const [file, text] of files) {
    const id = file.slice(0, -3);
    const definition = definitions[id];
    assert.equal(definition.system, text.split('\n---\n').slice(1).join('\n---\n').trim());
    assert.deepEqual(agents.get(id), { ...definition, permissions: [base, ...definition.permissions ?? []] });
  }
  agents.clear();
  const [existing, configured] = Object.keys(definitions);
  agents.set(existing, { system: 'Existing agent' });
  registerAgents(ctx, { [configured]: {} });
  assert.deepEqual(agents.get(existing), { system: 'Existing agent' });
  assert.ok(!agents.has(configured));
  assert.equal(agents.size, files.size - 1);
});

test('V2 verification rejects missing, duplicate or altered agents and changed permission order', () => {
  const defaults = [base, { action: 'read', resource: 'matrix-control.txt', effect: 'deny' }, tail];
  const agents = Object.entries(definitions).map(([id, fields]) => ({
    id, ...fields, permissions: [base, ...fields.permissions ?? [], tail],
  }));
  const check = rows => verify(definitions, { version: '2.6.4', agents: rows, defaults });
  check(agents);
  assert.throws(() => check(agents.slice(1)));
  assert.throws(() => check([...agents, agents[0]]));
  const explorer = agents.find(a => a.id === 'aidrian-explorer');
  for (const change of [
    { id: 'aidrian-unknown' }, { mode: 'primary' }, { description: '' },
    { system: explorer.system.slice(0, -1) }, { permissions: [base, tail] },
    { permissions: explorer.permissions.toReversed() },
  ]) {
    assert.throws(() => check(agents.map(a => a === explorer ? { ...a, ...change } : a)));
  }
});
