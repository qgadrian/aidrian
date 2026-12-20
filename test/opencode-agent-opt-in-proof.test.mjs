import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { verify } from '../scripts/opencode-agent-opt-in-proof.mjs';

function fixture() {
  const agents = ['enabled', 'partial', 'markdown', 'same-layer'].map(name => ({
    id: `proof-${name}`, mode: 'subagent',
    description: `${['partial', 'markdown'].includes(name) ? 'Project' : 'Global'} ${name}`,
    system: name === 'markdown' ? 'Project instructions.' : 'Global instructions.',
    permissions: [{ action: 'subagent', resource: '*', effect: 'deny' }],
  }));
  const offers = [agents.map(a => `- ${a.id}: ${a.description}`).sort()];
  return [[{ version: '2.6.6', agents }], offers];
}

test('only explicit entries and the Markdown negative control reach the first offer', () => {
  verify(...fixture());
  for (const id of ['proof-disabled', 'proof-off', 'proof-package']) {
    const [events, offers] = fixture();
    assert.throws(() => verify(events, [[...offers[0], `- ${id}: unexpected`]]), assert.AssertionError);
    events[0].agents.push({ id });
    assert.throws(() => verify(events, offers), assert.AssertionError);
  }
});

test('project Markdown supplies instructions and partial JSON retains inherited restrictions', () => {
  const [events, offers] = fixture();
  const [, partial, markdown] = events[0].agents;
  markdown.system = 'Global instructions.';
  assert.throws(() => verify(events, offers), assert.AssertionError);
  markdown.system = 'Project instructions.';
  partial.permissions.push({ action: 'subagent', resource: '*', effect: 'allow' });
  assert.throws(() => verify(events, offers), assert.AssertionError);
});
