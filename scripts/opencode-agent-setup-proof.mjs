import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dispatch, run } from './opencode-identity-proof.mjs';
import { agentSnippet } from '../plugins/aidrian/opencode/agent-export.mjs';
import { coordinator } from '../plugins/aidrian/opencode/orchestration.mjs';
import { setup } from '../plugins/aidrian/scripts/opencode-agent-setup.mjs';

const explorer = 'aidrian-explorer';
const catalog = agentSnippet(['aidrian-orchestrator', explorer]).agents;
const expected = {
  [coordinator]: { ...catalog['aidrian-orchestrator'], mode: 'primary' },
  [explorer]: catalog[explorer],
};

function fingerprint(messages) {
  return createHash('sha256').update(JSON.stringify(messages)).digest('hex');
}

export function primaryRequests(requests, observations) {
  return requests.flatMap(({ key, ...request }) => {
    const matches = observations.filter(row => row.key === key);
    assert.equal(matches.length, 1, 'Expected one native request per observed message list');
    const [{ kind, agent }] = matches;
    if (kind === 'title') return [];
    assert.equal(kind, 'primary');
    assert.equal(agent, request.id);
    return [request];
  });
}

export function verify(agents, requests, disabled) {
  const ids = disabled ? [coordinator] : [coordinator, explorer];
  assert.deepEqual(agents.map(role => role.id).sort(), ids);
  for (const { id, description, mode, system, permissions, model } of agents) {
    const role = expected[id];
    assert.ok(model == null, `${id} must inherit its model`);
    const effective = role.permissions.map(rule =>
      permissions.findLast(p => p.action === rule.action || p.action === '*'));
    assert.deepEqual({ description, mode, system, permissions: effective }, role);
  }
  assert.deepEqual(requests, ids.map(id => ({ id, model: 'parent', instructions: true })));
}

function probe(disabled) {
  const requests = [];
  return {
    rootModel: 'parent',
    models: { parent: { name: 'parent', tool_call: true } },
    configure(dir, write) {
      const root = join(dir, 'config/opencode');
      mkdirSync(root, { recursive: true });
      const roles = setup(root, 'install', [coordinator, explorer], true);
      assert.deepEqual(roles.map(row => row.action), ['install', 'install']);
      const config = JSON.parse(readFileSync(join(dir, 'opencode.json'), 'utf8'));
      // The runner passes localprobe/parent explicitly. Falling back to the
      // project default must be distinguishable from inheriting that selection.
      config.model = 'localprobe/probe';
      config.default_agent = coordinator;
      if (disabled) config.agents = { [explorer]: { disabled: true } };
      write('opencode.json', config);
      writeFileSync(join(dir, 'server.mjs'), `
        import { appendFileSync, writeFileSync } from 'node:fs';
        import { createHash } from 'node:crypto';
        ${fingerprint}
        export default { id: 'identity-proof', async setup(ctx) {
          await ctx.session.hook('http.request', async ({ request, kind, agent }) => {
            const { messages } = await request.clone().json();
            const row = { key: fingerprint(messages), kind, agent };
            appendFileSync(${JSON.stringify(join(dir, 'kinds'))}, JSON.stringify(row) + '\\n');
          });
          let recorded = false;
          await ctx.session.hook('prompt', async () => {
            if (recorded) return;
            recorded = true;
            const { data } = await ctx.agent.list({});
            const agents = data.filter(a => a.id.startsWith('aidrian-'));
            writeFileSync(${JSON.stringify(join(dir, 'events'))}, JSON.stringify({ version: ctx.app.version, agents }) + '\\n');
          });
        } };
      `);
    },
    calls(child) {
      if (disabled || child) return [];
      return [['subagent', { ...dispatch, agent: explorer }]];
    },
    observe({ model, messages }, { root, child, index }) {
      if (index || (!root && !child)) return;
      const id = child ? explorer : coordinator;
      const instructions = messages.some(m => m.role === 'system' &&
        typeof m.content === 'string' && m.content.includes(expected[id].system));
      requests.push({ id, model, instructions, key: fingerprint(messages) });
    },
    verify(_, [{ version, agents }], load) {
      const observations = load('kinds').trim().split('\n').map(JSON.parse);
      console.log('Native request kinds:', observations.map(row => row.kind).join(', '));
      verify(agents, primaryRequests(requests, observations), disabled);
      console.log(`OpenCode ${version}: managed roles verified (explorer disabled: ${disabled}).`);
    },
  };
}

if (process.argv[1] === import.meta.filename) {
  await run(probe(false));
  await run(probe(true));
}
