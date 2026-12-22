// Opt in with node scripts/opencode-permission-order-proof.mjs. Only synthetic files and a loopback model.
import assert from 'node:assert/strict';
import { proofVersion } from './opencode-proof-version.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dispatch, run } from './opencode-identity-proof.mjs';

const agent = 'order-specialist';
const allowed = 'sibling.txt';
const restricted = 'restricted.txt';
const rule = (resource, effect = 'deny') => ({ action: 'read', resource, effect });
const globalRule = rule('global.txt');
const projectRules = [rule('project.txt'), rule(allowed, 'allow')];
const appended = rule(restricted, 'allow');
const later = rule('later.txt');
const override = rule(restricted);

function configure(dir, write, control) {
  mkdirSync(join(dir, 'config/opencode'), { recursive: true });
  mkdirSync(join(dir, '.opencode'));
  write('config/opencode/opencode.json', { permissions: [globalRule] });
  write('.opencode/opencode.json', {
    permissions: projectRules,
    agents: { [agent]: { description: 'Project specialist', permissions: control ? [] : [override] } },
  });
  write(allowed, 'sibling-content');
  write(restricted, 'restricted-content');
  writeFileSync(join(dir, 'server.mjs'), `
    import { appendFileSync } from 'node:fs';
    export default { id: 'identity-proof', async setup(ctx) {
      const id = ${JSON.stringify(agent)};
      const record = row => appendFileSync(${JSON.stringify(join(dir, 'events'))}, JSON.stringify(row) + '\\n');
      await ctx.agent.transform(editor => {
        if (editor.get(id)) throw Error('Expected a fresh transform target');
        editor.update(id, target => {
          record({ stage: 'before', permissions: target.permissions });
          target.mode = 'subagent';
          target.description = 'Transform specialist';
          target.permissions = [...target.permissions, ${JSON.stringify(appended)}];
        });
      });
      await ctx.agent.transform(editor => {
        editor.update(id, target => {
          record({ stage: 'later', permissions: target.permissions });
          target.permissions = [...target.permissions, ${JSON.stringify(later)}];
        });
      });
      await ctx.tool.hook('execute.before', async ({ tool, agent, input }) => {
        if (tool !== 'read') return;
        const { data } = await ctx.agent.list({});
        const { description, permissions } = data.find(a => a.id === id);
        record({ stage: 'read', version: ctx.app.version, agent, path: input.path, description, permissions });
      });
    } };
  `);
}

export function verify(events, results, control) {
  assert.deepEqual(events.map(e => e.stage), ['before', 'later', 'read', 'read']);
  const [before, second, ...reads] = events;
  const markers = [appended, later, globalRule, ...projectRules, override];
  const select = rules => rules.filter(r => markers.some(m => m.resource === r.resource));
  assert.deepEqual(select(before.permissions), []);
  assert.deepEqual(second.permissions, [...before.permissions, appended]);
  assert.deepEqual(reads.map(e => e.path), [allowed, restricted]);
  const version = proofVersion(reads[0].version);
  for (const row of reads) {
    assert.equal(row.version, version);
    assert.equal(row.agent, agent);
    assert.equal(row.description, 'Project specialist');
    assert.deepEqual(select(row.permissions), markers);
  }
  assert.equal(results.length, 2);
  assert.match(results[0], /1: "sibling-content"/u);
  assert.deepEqual(JSON.parse(results[1]), {
    error: { type: 'permission.rejected', message: 'Permission denied: read' }, content: [],
  });
  for (const result of results) assert.doesNotMatch(result, /restricted-content/u);

  // Compare every rule, including host defaults and any intervening wildcards.
  const expected = reads.map(row => {
    const index = row.permissions.findIndex(r => r.action === override.action &&
      r.resource === override.resource && r.effect === override.effect);
    return { ...row, permissions: row.permissions.toSpliced(index, 1) };
  });
  assert.deepEqual(control.events, [before, second, ...expected]);
  assert.equal(control.results.length, 2);
  assert.match(control.results[0], /1: "sibling-content"/u);
  assert.match(control.results[1], /1: "restricted-content"/u);
  return version;
}

function trial(control) {
  const results = [];
  return run({
    configure: (dir, write) => configure(dir, write, control),
    calls: child => child ? [allowed, restricted].map(path => ['read', { path }]) : [['subagent', { ...dispatch, agent }]],
    observe({ messages }, { child, index }) {
      if (child && index) results.push(messages.findLast(m => m.role === 'tool').content);
    },
    verify: (_, events) => ({ events, results }),
  });
}

if (process.argv[1] === import.meta.filename) {
  const { events, results } = await trial(false);
  const version = verify(events, results, await trial(true));
  console.log(`OpenCode ${version}: verified permission order, sibling read, project denial and positive control.`);
}
