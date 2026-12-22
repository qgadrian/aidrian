import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { verify } from '../scripts/opencode-jsonc-visibility-proof.mjs';

function fixture() {
  const agents = [];
  const offer = [];
  for (const source of ['json', 'md']) {
    const role = (kind, description, hidden = false) => {
      const id = `proof-${source}-${kind}`;
      agents.push({ id, description, hidden, mode: 'subagent', system: `${id} instructions.` });
    };
    role('control', 'Original');
    role('partial', 'Changed');
    role('hidden', 'Original', true);
    offer.push(`- proof-${source}-control: Original`, `- proof-${source}-partial: Changed`);
  }
  return { agents, offer, check: () => verify([{ version: '2.6.6', agents }], offer) };
}

test('project JSONC preserves inherited roles but advertises only visible ones', () => fixture().check());

test('role evidence reports the observed release and rejects missing or incompatible versions', () => {
  const { agents, offer } = fixture();
  const check = version => verify([{ version, agents }], offer);
  for (const version of ['2.6.4', '2.6.8', '2.10.0']) assert.equal(check(version), version);
  for (const version of ['1.6.4', '3.6.8', undefined]) assert.throws(() => check(version), assert.AssertionError);
});

for (const source of ['json', 'md']) {
  test(`${source}: reject restored disabled roles and advertised hidden roles`, () => {
    const { agents, offer, check } = fixture();
    agents.push({ ...agents[0], id: `proof-${source}-disabled` });
    assert.throws(check, assert.AssertionError);
    agents.pop();
    offer.push(`- proof-${source}-hidden: Original`);
    assert.throws(check, assert.AssertionError);
  });

  test(`${source}: reject lost overrides, inheritance and hidden flags`, () => {
    for (const [kind, field, value] of [['partial', 'description', 'Original'], ['partial', 'system', undefined],
      ['partial', 'mode', 'primary'], ['hidden', 'hidden', false]]) {
      const { agents, check } = fixture();
      agents.find(a => a.id === `proof-${source}-${kind}`)[field] = value;
      assert.throws(check, assert.AssertionError);
    }
    const { offer, check } = fixture();
    const index = offer.indexOf(`- proof-${source}-partial: Changed`);
    offer[index] = `- proof-${source}-partial: Original`;
    assert.throws(check, assert.AssertionError);
  });
}
