// Opt-in negative proof: a prompt-time list loses disabled IDs. Only the root reads a marker.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { run } from './opencode-identity-proof.mjs';
import { roleProofVersion } from './opencode-proof-version.mjs';

const ids = ['proof-partial', 'proof-markdown', 'proof-disabled', 'proof-fallback'];

function configure(dir, write) {
  mkdirSync(path.join(dir, '.opencode/agents'), { recursive: true });
  write('marker.txt', 'precedence');
  write('.opencode/opencode.json', { agents: {
    'proof-partial': { description: 'Project partial' },
    'proof-disabled': { disabled: true },
  } });
  writeFileSync(path.join(dir, '.opencode/agents/proof-markdown.md'),
    '---\ndescription: Project Markdown\nmode: subagent\n---\nProject instructions.\n');
  writeFileSync(path.join(dir, 'server.mjs'), `
    import { appendFileSync } from 'node:fs';
    import { registerAgents } from '${new URL('../plugins/aidrian/opencode/agents.mjs', import.meta.url).href}';
    export default { id: 'identity-proof', async setup(ctx) {
      const ids = ${JSON.stringify(ids)};
      const catalog = Object.fromEntries(ids.map(id => [id, {
        description: 'Plugin ' + id, mode: 'subagent', system: 'Plugin instructions.',
        permissions: [{ action: 'edit', resource: 'proof.txt', effect: 'deny' }],
      }]));
      async function snapshot(stage) {
        const { data } = await ctx.agent.list({});
        const agents = data.filter(a => ids.includes(a.id));
        const row = { stage, version: ctx.app.version, agents };
        appendFileSync(${JSON.stringify(path.join(dir, 'events'))}, JSON.stringify(row) + '\\n');
        return Object.fromEntries(agents.map(a => [a.id, a]));
      }
      await snapshot('setup');
      let started = false;
      await ctx.session.hook('prompt', async () => {
        if (started) return;
        started = true;
        const configured = await snapshot('prompt');
        await registerAgents(ctx, configured, catalog);
        await ctx.agent.reload();
        await snapshot('reload');
      });
      await ctx.tool.hook('execute.before', async ({ tool }) => snapshot(tool));
    } };
  `);
}

export function verify(events, offers) {
  assert.deepEqual(events.map(e => e.stage), ['setup', 'prompt', 'reload', 'read']);
  const [setup, prompt, reload, read] = events;
  const version = roleProofVersion(setup.version);
  assert.ok(events.every(e => e.version === version));
  assert.deepEqual(setup.agents, []);
  const byId = row => Object.fromEntries(row.agents.map(a => [a.id, a]));
  const before = byId(prompt);
  assert.deepEqual(Object.keys(before).sort(), ['proof-markdown', 'proof-partial']);
  assert.equal(before['proof-partial'].description, 'Project partial');
  assert.equal(before['proof-partial'].mode, 'primary');
  assert.equal(before['proof-partial'].system, undefined);
  assert.equal(before['proof-markdown'].description, 'Project Markdown');
  assert.equal(before['proof-markdown'].system, 'Project instructions.');

  const after = byId(reload);
  assert.deepEqual(byId(read), after);
  for (const id of Object.keys(before)) assert.deepEqual(after[id], before[id], id);
  // A fixed host should fail this characterization and prompt a fresh precedence check.
  for (const id of ['proof-disabled', 'proof-fallback']) {
    assert.equal(after[id]?.system, 'Plugin instructions.', id);
  }
  assert.deepEqual(offers, [[
    '- proof-disabled: Plugin proof-disabled',
    '- proof-fallback: Plugin proof-fallback',
    '- proof-markdown: Project Markdown',
  ]]);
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
      return events[0].version;
    },
  };
}

if (process.argv[1] === import.meta.filename) {
  const version = await run(probe());
  console.log(`OpenCode ${version}: prompt discovery preserved partial JSON and Markdown but advertised a disabled agent.`);
}
