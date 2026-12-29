import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readCatalog } from '../plugins/aidrian/opencode/agents.mjs';
import { roles, verify } from '../scripts/opencode-role-permissions-proof.mjs';

const role = 'aidrian-backend-developer';
const actions = ['edit', 'shell', 'subagent'];
const offered = Array(5).fill(actions);
const row = (agent, tool, id, fields) => ({
  version: '2.6.6', status: 'completed', agent, tool, id, sessionID: id, ...fields,
});
const root = 'ses_root';
const child = 'ses_child';
const leaf = 'ses_leaf';
const events = [
  row('build', 'subagent', root, { target: role, outputID: child }),
  row(role, 'read', child, { parent: root, path: 'marker.txt', content: 'before\n' }),
  row(role, 'edit', child, { parent: root }),
  row(role, 'shell', child, { parent: root, exit: 0, output: 'role-ok' }),
  row(role, 'subagent', child, { parent: root, target: 'general', outputID: leaf }),
  row('general', 'read', leaf, { parent: child, path: 'marker.txt', content: 'after\n' }),
];

test('packaged roles match the documented actions after a control read', () => {
  for (const [agent, allowed] of [
    ['aidrian-explorer', []],
    ['aidrian-backend-developer', ['edit', 'shell', 'subagent']],
    ['aidrian-harness-mechanic', ['edit', 'shell']],
    ['aidrian-architect', ['shell', 'subagent']],
    ['aidrian-code-reviewer', ['shell']],
    ['aidrian-product-manager', ['subagent']],
  ]) {
    const marker = allowed.includes('edit') ? 'after\n' : 'before\n';
    const rows = [{ ...events[0], target: agent }, { ...events[1], agent }];
    for (const event of events.slice(2, 5)) {
      if (allowed.includes(event.tool)) rows.push({ ...event, agent });
    }
    if (allowed.includes('subagent')) rows.push({ ...events[5], content: marker });
    const turns = Array(allowed.length + 2).fill(allowed);
    assert.deepEqual(verify(agent, turns, rows, marker).completed, allowed, agent);
    if (agent === 'aidrian-harness-mechanic') {
      // The same complete edit and shell trace is wrong for the architect, despite the equal action count.
      const architect = 'aidrian-architect';
      const wrong = rows.map(event => event.id === root ? { ...event, target: architect } : { ...event, agent: architect });
      assert.throws(() => verify(architect, turns, wrong, marker), assert.AssertionError);
    }
  }
});

test('advertisement, successful execution and parentage are independent requirements', () => {
  const check = rows => verify(role, offered, rows, 'after\n');
  assert.deepEqual(check(events).completed, actions);
  for (const version of ['2.6.4', '2.6.7', '2.11.0']) {
    assert.equal(check(events.map(event => ({ ...event, version }))).version, version);
  }
  assert.throws(() => check(events.with(0, { ...events[0], version: '2.6.7' })));
  for (const version of [undefined, '2.11', '3.0.0']) {
    assert.throws(() => check(events.map(event => ({ ...event, version }))), assert.AssertionError);
  }
  assert.throws(() => verify(role, offered.with(-1, ['edit']), events, 'after\n'));
  assert.throws(() => verify(role, [], events, 'after\n'));
  assert.throws(() => verify(role, offered, events, 'before\n'));
  assert.throws(() => check(events.slice(0, -1)));
  for (const [index, change] of [[0, { outputID: leaf }], [1, { agent: 'general' }],
    [1, { path: 'other' }], [1, { content: 'after\n' }], [5, { path: 'other' }], [5, { content: 'before\n' }],
    [2, { status: 'denied' }], [3, { exit: 1 }], [3, { output: '' }], [5, { parent: root }]]) {
    assert.throws(() => check(events.with(index, { ...events[index], ...change })));
  }
});

test('explorer needs a positive read control and no advertised restricted action', () => {
  const explorer = 'aidrian-explorer';
  const rows = [{ ...events[0], target: explorer }, { ...events[1], agent: explorer }];
  assert.deepEqual(verify(explorer, [[], []], rows, 'before\n').completed, []);
  for (const name of actions) assert.throws(() => verify(explorer, [[], [name]], rows, 'before\n'));
  assert.throws(() => verify(explorer, [[]], rows, 'before\n'));
  assert.throws(() => verify(explorer, [[], []], rows.slice(0, 1), 'before\n'));
  assert.throws(() => verify(explorer, [[], []], rows, 'after\n'));
});

// The permission pattern of a catalog entry: which of the three restricted actions it keeps. The live probe runs one
// role a pattern, and the parity clause it answers asks for edit, shell and delegation outcomes for *each* pattern, so
// the clause holds only while the probe's roles cover every pattern the packaged catalog has. Derive the patterns from
// the catalog rather than listing them: a role added inside a pattern already probed changes nothing, but a packaged
// role in a seventh pattern would otherwise leave the clause unanswered with nothing failing.
// Only a deny restricts: an allow or an ask rule naming an action leaves it reachable, so bucketing by the action
// alone would fold a role that can edit onto one that cannot, which is the same silent pass this case exists to close.
const patternOf = (fields) => actions.filter((action) => !fields.permissions
  .some((rule) => rule.action === action && rule.effect === 'deny')).join('+');

// Every packaged rule denies one of the three actions outright, as the live proof's restrictions() asserts for its six
// roles. The derivation reads the other 25 too, so it asserts the same shape: a rule with another effect or resource,
// such as a provider-level allow, is a pattern it cannot read, and must stop the run rather than be bucketed.
function assertDenyShape(catalog) {
  for (const [id, fields] of Object.entries(catalog)) {
    for (const rule of fields.permissions) {
      assert.deepEqual(rule, { action: rule.action, resource: '*', effect: 'deny' }, id);
      assert.ok(actions.includes(rule.action), `${id} restricts ${rule.action}, which is not one of the three`);
    }
  }
}

// The patterns of `catalog` that no role in `probed` has, each named by its kept actions. An unknown probe role fails:
// a renamed or dropped packaged role must not silently stop covering its pattern.
function uncovered(catalog, probed) {
  const covered = new Set(probed.map((role) => {
    const fields = catalog[`aidrian-${role}`];
    assert.ok(fields, `the probe names ${role}, which the packaged catalog does not hold`);
    return patternOf(fields);
  }));
  return [...new Set(Object.values(catalog).map(patternOf))].filter((pattern) => !covered.has(pattern)).sort();
}

test('every permission pattern of the packaged catalog has a role in the live probe', () => {
  const catalog = readCatalog();
  assertDenyShape(catalog);
  assert.deepEqual(uncovered(catalog, roles), [],
    'a packaged role in a permission pattern the probe never runs leaves the parity clause "verify edit, shell and '
    + 'delegation outcomes for each permission pattern" unanswered: add a role of that pattern to `roles` in '
    + 'scripts/opencode-role-permissions-proof.mjs and record the live run in docs/providers/opencode.md');
  // A role added inside a pattern the probe already runs stays silent; a seventh pattern does not.
  assert.deepEqual(uncovered({ ...catalog, 'aidrian-sibling': catalog['aidrian-code-reviewer'] }, roles), []);
  const deny = (action) => ({ action, resource: '*', effect: 'deny' });
  assert.deepEqual(uncovered({ ...catalog, 'aidrian-editor': { permissions: [deny('shell'), deny('subagent')] } }, roles), ['edit'],
    'no packaged role is edit-only, so one would be a seventh pattern');
  assert.deepEqual(uncovered({ ...catalog, 'aidrian-editor': { permissions: [deny('shell')] } }, roles), ['edit+subagent']);
  // An action a rule allows instead of denying stays reachable, so the role keeps it rather than being bucketed as
  // restricted on it, and the shape check stops the run on the rule the derivation cannot read.
  const reachable = { permissions: [deny('shell'), { action: 'subagent', resource: '*', effect: 'allow' }] };
  assert.equal(patternOf(reachable), 'edit+subagent');
  assert.throws(() => assertDenyShape({ 'aidrian-reachable': reachable }), assert.AssertionError);
  assert.throws(() => assertDenyShape({ 'aidrian-scoped': { permissions: [{ action: 'edit', resource: 'src/*', effect: 'deny' }] } }), assert.AssertionError);
  assert.throws(() => assertDenyShape({ 'aidrian-other': { permissions: [deny('browser')] } }), assert.AssertionError);
  // Dropping a probe role uncovers the pattern it was the only one for.
  assert.deepEqual(uncovered(catalog, roles.filter((role) => role !== 'product-manager')), ['subagent']);
  assert.deepEqual(uncovered(catalog, roles.filter((role) => role !== 'explorer')), ['']);
  assert.throws(() => uncovered(catalog, ['renamed-role']), assert.AssertionError);
});
