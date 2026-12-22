// Observe catalog visibility only. No registration, reload or tool calls.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { isProofEntry } from './opencode-embedded-history-proof.mjs';
import { run } from './opencode-identity-proof.mjs';
import { roleProofVersion } from './opencode-proof-version.mjs';

const sources = ['json', 'md'];

function configure(dir, write) {
  const global = {};
  const project = {};
  mkdirSync(`${dir}/config/opencode/agents`, { recursive: true });
  for (const source of sources) {
    const prefix = `proof-${source}`;
    for (const kind of ['control', 'partial', 'hidden', 'disabled']) {
      const id = `${prefix}-${kind}`;
      if (source === 'json') global[id] = { mode: 'subagent', description: 'Original', system: `${id} instructions.` };
      else writeFileSync(`${dir}/config/opencode/agents/${id}.md`,
        `---\nmode: subagent\ndescription: Original\n---\n${id} instructions.\n`);
    }
    project[`${prefix}-partial`] = { description: 'Changed' };
    project[`${prefix}-hidden`] = { hidden: true };
    project[`${prefix}-disabled`] = { disabled: true };
  }
  write('config/opencode/opencode.json', { agents: global });
  writeFileSync(`${dir}/opencode.jsonc`, `// Project overrides\n${JSON.stringify({ agents: project })}`);
  writeFileSync(`${dir}/server.mjs`, `
    import { appendFileSync } from 'node:fs';
    export default { id: 'identity-proof', async setup(ctx) {
      await ctx.session.hook('prompt', async () => {
        const { data } = await ctx.agent.list({});
        const agents = data.filter(a => a.id.startsWith('proof-'))
          .map(({ id, mode, description, system, hidden }) => ({ id, mode, description, system, hidden }));
        appendFileSync(${JSON.stringify(`${dir}/events`)}, JSON.stringify({ version: ctx.app.version, agents }) + '\\n');
      });
    } };
  `);
}

export function verify(events, offer) {
  assert.equal(events.length, 1);
  const [{ version, agents }] = events;
  roleProofVersion(version);
  const expected = sources.flatMap(source => ['control', 'hidden', 'partial'].map(kind => {
    const id = `proof-${source}-${kind}`;
    return { id, mode: 'subagent', description: kind === 'partial' ? 'Changed' : 'Original',
      system: `${id} instructions.`, hidden: kind === 'hidden' };
  }));
  assert.deepEqual(agents.toSorted((a, b) => a.id.localeCompare(b.id)), expected);
  assert.deepEqual(offer, expected.filter(a => !a.hidden).map(a => `- ${a.id}: ${a.description}`));
  return version;
}

if (isProofEntry(import.meta)) {
  let offer;
  const version = await run({
    configure,
    calls: () => [],
    observe({ tools }, { root, index }) {
      // SHORTCUT: the first offer suffices for visibility. Trace request kind and order independently
      // of tools to distinguish a title, an empty first primary request and a retry.
      if (!root || index || !tools?.length || offer !== undefined) return;
      const catalog = tools?.find(t => t.function.name === 'subagent')?.function.description ?? '';
      offer = catalog.split('\n').filter(line => line.includes('proof-')).sort();
    },
    verify(_, events) { return verify(events, offer); },
  }).catch(() => {
    throw new Error('OpenCode JSONC visibility proof failed. Check host version, effective roles and first offer.');
  });
  console.log(`OpenCode ${version}: six effective roles, four advertised, both project overrides inherited instructions.`);
}
