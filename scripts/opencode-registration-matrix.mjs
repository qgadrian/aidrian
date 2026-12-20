// Opt-in V2 proof. Only the root reads a fixture; no catalog agent runs.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { renderAgents } from './build.mjs';
import { run } from './opencode-identity-proof.mjs';

export function catalog() {
  const agents = {};
  for (const [file, markdown] of renderAgents('opencode')) {
    assert.match(file, /^aidrian-[\w-]+\.md$/u);
    const end = markdown.indexOf('\n---\n');
    assert.ok(markdown.startsWith('---\n') && end > 4, file);
    const fields = parse(markdown.slice(4, end));
    const system = markdown.slice(end + 5).trim();
    assert.ok(system && fields.description, file);
    assert.equal(fields.mode, 'subagent', file);
    agents[path.basename(file, '.md')] = { ...fields, system };
  }
  assert.ok(Object.keys(agents).length);
  return agents;
}

// Stand-in for the runtime registration helper, serialized into the private plugin.
export function register(editor, agents, configured) {
  for (const [id, { permissions = [], ...fields }] of Object.entries(agents)) {
    if (Object.hasOwn(configured, id) || editor.get(id)) continue;
    editor.update(id, target => {
      Object.assign(target, fields);
      target.permissions = [...target.permissions, ...permissions];
    });
  }
}

const project = {
  description: 'Project explorer', mode: 'primary', system: 'Project instructions.',
  permissions: [{ action: 'shell', resource: '*', effect: 'allow' }],
};
const marker = { action: 'read', resource: 'matrix-control.txt', effect: 'deny' };

export function verify(expected, { version, agents, defaults }) {
  assert.equal(version, '2.6.4');
  assert.deepEqual(agents.map(a => a.id).sort(), Object.keys(expected).sort());
  // The control marks where V2 inserts agent rules among host defaults.
  const index = defaults.findIndex(rule => rule.resource === marker.resource);
  assert.deepEqual(defaults[index], marker);
  for (const agent of agents) {
    const { permissions = [], ...fields } = expected[agent.id];
    for (const [key, value] of Object.entries(fields)) {
      assert.deepEqual(agent[key], value, `${agent.id}: ${key}`);
    }
    assert.deepEqual(agent.permissions, defaults.toSpliced(index, 1, ...permissions), agent.id);
  }
}

export function probe(collision) {
  const agents = catalog();
  const overrides = collision ? { 'aidrian-explorer': project } : {};
  assert.ok(agents['aidrian-explorer']);
  return {
    calls: () => [['read', { path: 'marker.txt' }]],
    configure(dir, write) {
      mkdirSync(path.join(dir, '.opencode'), { recursive: true });
      const control = { mode: 'subagent', permissions: [marker] };
      write('.opencode/opencode.json', { agents: { control, ...overrides } });
      write('marker.txt', 'registration');
      writeFileSync(path.join(dir, 'server.mjs'), `
        import { appendFileSync, readFileSync } from 'node:fs';
        export default { id: 'identity-proof', async setup(ctx) {
          const definitions = ${JSON.stringify(agents)};
          const file = ctx.location.directory + '/.opencode/opencode.json';
          const configured = JSON.parse(readFileSync(file, 'utf8')).agents;
          await ctx.agent.transform(editor => (${register})(editor, definitions, configured));
          await ctx.tool.hook('execute.before', async ({ tool, agent }) => {
            if (tool !== 'read' || agent !== 'build') throw new Error('Unexpected tool call');
            const { data } = await ctx.agent.list({});
            const agents = data.filter(a => a.id.startsWith('aidrian-'));
            const defaults = data.find(a => a.id === 'control').permissions;
            const row = { version: ctx.app.version, agents, defaults };
            appendFileSync(${JSON.stringify(path.join(dir, 'events'))}, JSON.stringify(row) + '\\n');
          });
        } };
      `);
    },
    verify(_, events) {
      assert.equal(events.length, 1);
      verify({ ...agents, ...overrides }, events[0]);
    },
  };
}

if (process.argv[1] === import.meta.filename) {
  for (const collision of [false, true]) await run(probe(collision));
  console.log(`OpenCode 2.6.4: verified ${Object.keys(catalog()).length} agents and project precedence.`);
}
