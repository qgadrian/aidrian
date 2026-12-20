// Compare a package directory with an explicit install in the isolated global agent directory.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { run } from './opencode-identity-proof.mjs';

function configure(dir, write) {
  function agent(folder, name, source) {
    const agents = path.join(dir, folder, 'agents');
    mkdirSync(agents, { recursive: true });
    writeFileSync(path.join(agents, `proof-${name}.md`), `---
description: ${source} ${name}
mode: subagent
permissions: [{action: subagent, resource: "*", effect: deny}]
---
${source} instructions.
`);
  }
  agent('.', 'package', 'Package');
  agent('config/opencode', 'same-layer', 'Global');
  agent('.opencode', 'markdown', 'Project');
  const agents = { 'proof-same-layer': { disabled: true }, 'proof-off': { disabled: true } };
  for (const name of ['enabled', 'disabled', 'partial', 'markdown', 'off']) {
    // Model an explicit JSON snippet with existing global entries left intact.
    agents[`proof-${name}`] ??= {
      description: `Global ${name}`, mode: 'subagent', system: 'Global instructions.',
      permissions: [{ action: 'subagent', resource: '*', effect: 'deny' }],
    };
  }
  write('config/opencode/opencode.json', { agents });
  write('.opencode/opencode.json', { agents: {
    'proof-disabled': { disabled: true },
    'proof-partial': { description: 'Project partial' },
  } });
  write('marker.txt', 'opt-in');
  writeFileSync(path.join(dir, 'server.mjs'), `
    import { appendFileSync } from 'node:fs';
    export default { id: 'identity-proof', async setup(ctx) {
      await ctx.session.hook('prompt', async () => {
        const { data } = await ctx.agent.list({});
        const agents = data.filter(a => a.id.startsWith('proof-'));
        const row = { version: ctx.app.version, agents };
        appendFileSync(${JSON.stringify(path.join(dir, 'events'))}, JSON.stringify(row) + '\\n');
      });
    } };
  `);
}

export function verify(events, offers) {
  assert.equal(events.length, 1);
  const [{ version, agents }] = events;
  assert.equal(version, '2.6.6');
  const expected = {
    'proof-enabled': 'Global enabled',
    'proof-markdown': 'Project markdown',
    'proof-partial': 'Project partial',
    // Negative control: global Markdown recreates a globally disabled ID.
    'proof-same-layer': 'Global same-layer',
  };
  assert.deepEqual(agents.map(a => a.id).sort(), Object.keys(expected));
  for (const agent of agents) {
    assert.equal(agent.description, expected[agent.id]);
    assert.equal(agent.mode, 'subagent');
    assert.equal(agent.system, agent.id === 'proof-markdown' ? 'Project instructions.' : 'Global instructions.');
    assert.deepEqual(agent.permissions.filter(p => p.action === 'subagent').at(-1),
      { action: 'subagent', resource: '*', effect: 'deny' });
  }
  assert.deepEqual(offers, [Object.entries(expected).map(([id, description]) => `- ${id}: ${description}`)]);
}

export function probe() {
  const offers = [];
  return {
    configure,
    calls: () => [['read', { path: 'marker.txt' }]],
    observe({ tools }, { root, index }) {
      const tool = tools?.find(t => t.function.name === 'subagent');
      if (root && !index && tool) {
        offers.push(tool.function.description.split('\n').filter(line => line.includes('proof-')).sort());
      }
    },
    verify(_, events) {
      verify(events, offers);
    },
  };
}

if (process.argv[1] === import.meta.filename) {
  await run(probe());
  console.log('OpenCode 2.6.6: explicit JSON respected project overrides and disables; global Markdown revived a global disable.');
}
