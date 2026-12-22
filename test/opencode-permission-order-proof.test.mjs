import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { verify } from '../scripts/opencode-permission-order-proof.mjs';

function fixture() {
  const deny = resource => ({ action: 'read', resource, effect: 'deny' });
  const allow = resource => ({ ...deny(resource), effect: 'allow' });
  const permissions = [allow('*'), allow('restricted.txt'), deny('later.txt'), deny('global.txt'),
    deny('project.txt'), allow('sibling.txt'), deny('restricted.txt')];
  const events = [
    { stage: 'before', permissions: permissions.slice(0, 1) },
    { stage: 'later', permissions: permissions.slice(0, 2) },
    ...['sibling.txt', 'restricted.txt'].map(path => ({
      stage: 'read', path, version: '2.6.6', agent: 'order-specialist',
      description: 'Project specialist', permissions: [...permissions],
    })),
  ];
  const results = ['1: "sibling-content"', JSON.stringify({
    error: { type: 'permission.rejected', message: 'Permission denied: read' }, content: [],
  })];
  const control = { events: structuredClone(events), results: [results[0], '1: "restricted-content"'] };
  for (const row of control.events.slice(2)) row.permissions.pop();
  return { events, results, control };
}

test('permission order requires both transforms and the same project override on both reads', () => {
  const { events, results, control } = fixture();
  verify(events, results, control);
  for (const change of [
    rows => rows[0].permissions.push(rows[2].permissions[3]),
    rows => rows[1].permissions.pop(),
    rows => rows[2].permissions.splice(2, 1),
    rows => rows[3].permissions.splice(3, 2, ...rows[3].permissions.slice(3, 5).reverse()),
    rows => rows[3].permissions.pop(),
    rows => { rows[2].description = 'Transform specialist'; },
    rows => { rows[3].agent = 'build'; },
  ]) {
    const copy = structuredClone(events);
    change(copy);
    assert.throws(() => verify(copy, results, control), assert.AssertionError);
  }
});

test('missing content, an unanswered prompt or a successful restricted read cannot stand in for enforcement', () => {
  const { events, results, control } = fixture();
  assert.throws(() => verify(events, ['missing', results[1]], control));
  assert.throws(() => verify(events, [results[0], results[1].replace('Permission denied: read', 'cannot ask')], control));
  assert.throws(() => verify(events, [results[0], '1: "restricted-content"'], control));
  assert.throws(() => verify(events, [results[0]], control));
});

test('only the exact override may differ and the control must read the restricted file', () => {
  const { events, results, control } = fixture();
  assert.throws(() => verify(events, results, { ...control, results }), assert.AssertionError);
  for (const row of events.slice(2)) {
    row.permissions.splice(2, 0, { action: 'read', resource: '*', effect: 'deny' });
  }
  assert.throws(() => verify(events, results, control), assert.AssertionError);
});
