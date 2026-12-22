import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { verify } from '../scripts/opencode-agent-precedence-proof.mjs';

function fixture() {
  const project = [
    { id: 'proof-partial', description: 'Project partial', mode: 'primary', permissions: [] },
    { id: 'proof-markdown', description: 'Project Markdown', system: 'Project instructions.' },
  ];
  const registered = [...project, ...['proof-disabled', 'proof-fallback'].map(id => ({
    id, system: 'Plugin instructions.',
  }))];
  const row = (stage, agents) => ({ stage, version: '2.6.6', agents: structuredClone(agents) });
  return [
    [row('setup', []), row('prompt', project), row('reload', registered), row('read', registered)],
    [['- proof-disabled: Plugin proof-disabled', '- proof-fallback: Plugin proof-fallback',
      '- proof-markdown: Project Markdown']],
  ];
}

test('one precedence trial must observe one host version', () => {
  const [events, offers] = fixture();
  events[0].version = '2.6.7';
  assert.throws(() => verify(events, offers), assert.AssertionError);
  verify(events.map(event => ({ ...event, version: '2.6.7' })), offers);
});

test('prompt discovery distinguishes visible overrides from disabled IDs', () => {
  verify(...fixture());
  const [events, offers] = fixture();
  events[1].agents.push({ id: 'proof-disabled' });
  assert.throws(() => verify(events, offers), assert.AssertionError);
});

test('the first tool description must actually advertise the disabled agent', () => {
  const [events, offers] = fixture();
  offers[0].shift();
  assert.throws(() => verify(events, offers), assert.AssertionError);
});

test('project agents must retain all fields through registration and the first tool call', () => {
  const [events, offers] = fixture();
  for (const row of events.slice(2)) row.agents[0].permissions.push({ action: 'edit', effect: 'deny' });
  assert.throws(() => verify(events, offers), assert.AssertionError);
});
