import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { probe, verify, verifyCatalog } from '../scripts/opencode-agent-opt-in-proof.mjs';
import { readCatalog } from '../plugins/aidrian/opencode/agents.mjs';

function nativeCatalog() {
  return Object.entries(readCatalog()).map(([id, fields]) => ({
    id, ...fields, permissions: [{ action: '*', resource: '*', effect: 'allow' }, ...fields.permissions],
  }));
}

test('unrestricted roles reject additional denials, including wildcard and scoped rules', () => {
  const agents = nativeCatalog();
  const role = agents.find(a => a.permissions.length === 1);
  for (const action of ['edit', 'shell', 'subagent', '*']) {
    for (const resource of ['*', 'private/*']) {
      role.permissions.push({ action, resource, effect: 'deny' });
      assert.throws(() => verifyCatalog(agents), assert.AssertionError, `${action}: ${resource}`);
      role.permissions.pop();
    }
  }
});

test('packaged denials retain their order after the baseline', () => {
  const agents = nativeCatalog();
  const { permissions } = agents.find(a => a.permissions.length > 2);
  [permissions[1], permissions[2]] = [permissions[2], permissions[1]];
  assert.throws(() => verifyCatalog(agents), assert.AssertionError);
});

test('the baseline must precede packaged restrictions, with no scoped exceptions', () => {
  const agents = nativeCatalog();
  const role = agents.find(a => a.permissions.length > 1);
  const baseline = role.permissions.shift();
  assert.throws(() => verifyCatalog(agents), assert.AssertionError);
  role.permissions.push(baseline);
  assert.throws(() => verifyCatalog(agents), assert.AssertionError);
  role.permissions.unshift(role.permissions.pop());
  role.permissions.push({ ...role.permissions[1], resource: 'private/*', effect: 'allow' });
  assert.throws(() => verifyCatalog(agents), assert.AssertionError);
});

test('native catalog keeps every role and its restrictions despite unrelated host defaults', () => {
  const agents = nativeCatalog();
  const role = agents.find(a => a.permissions.length > 1);
  role.permissions.push({ action: 'browser', resource: '*', effect: 'deny' });
  verifyCatalog(agents);
  assert.throws(() => verifyCatalog(agents.map(a => ({ ...a, model: 'localprobe/fixed' }))), assert.AssertionError);
  assert.throws(() => verifyCatalog(agents.slice(1)), assert.AssertionError);
  role.permissions.push({ ...role.permissions[1], effect: 'allow' });
  assert.throws(() => verifyCatalog(agents), assert.AssertionError);
});

test('managed setup installs exactly the packaged Markdown roles without JSON fallback', t => {
  const dir = mkdtempSync(join(tmpdir(), 'managed-catalog-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  probe(true).configure(dir, (name, value) => {
    if (name === 'config/opencode/opencode.json') {
      assert.deepEqual(Object.keys(value.agents).filter(id => id.startsWith('aidrian-')), []);
    }
    writeFileSync(join(dir, name), JSON.stringify(value));
  });
  const files = readdirSync(join(dir, 'config/opencode/agents')).filter(name => name.startsWith('aidrian-'));
  assert.deepEqual(files.sort(), Object.keys(readCatalog()).map(id => `${id}.md`).sort());
});

test('only the first primary offer counts and each effective role must appear exactly once', () => {
  const [events, [controls]] = fixture();
  const catalog = nativeCatalog();
  events[0].catalog = catalog;
  const lines = catalog.map(a => `- ${a.id}: ${a.description}`);
  function check(first) {
    const trial = probe();
    function observe(root, index, entries) {
      const description = [...controls, ...entries].join('\n');
      trial.observe({ tools: [{ function: { name: 'subagent', description } }] }, { root, index });
    }
    observe(false, 0, lines);
    observe(true, 0, first);
    observe(true, 1, lines);
    trial.verify(null, events);
  }
  check(lines);
  for (const bad of [lines.slice(1), [...lines, lines[0]], [...lines, '- aidrian-coordinator: extra'],
    [`${lines[0]} changed`, ...lines.slice(1)]]) {
    assert.throws(() => check(bad), assert.AssertionError);
  }
});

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
