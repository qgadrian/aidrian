// Compare a package directory with an explicit install in the isolated global agent directory.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { run } from './opencode-identity-proof.mjs';
import { roleProofVersion } from './opencode-proof-version.mjs';
import { agentSnippet } from '../plugins/aidrian/opencode/agent-export.mjs';
import { readCatalog } from '../plugins/aidrian/opencode/agents.mjs';
import { probe as dialogue } from './opencode-agent-defaults-proof.mjs';

function configure(dir, write, managed) {
  const ids = Object.keys(readCatalog());
  if (managed) {
    // Setup requires a clean global directory before the unrelated precedence fixtures.
    const config = path.join(dir, 'config');
    const root = path.join(config, 'opencode');
    mkdirSync(root, { recursive: true });
    const cli = fileURLToPath(new URL('../plugins/aidrian/scripts/opencode-agent-setup.mjs', import.meta.url));
    const result = execFileSync(process.execPath, [cli, '--apply', 'install', ...ids], {
      cwd: dir, env: { HOME: dir, XDG_CONFIG_HOME: config }, encoding: 'utf8', timeout: 5000,
    });
    assert.deepEqual(JSON.parse(result), { root, apply: true, roles: ids.map(id => ({ id, action: 'install' })) });
  }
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
  if (!managed) Object.assign(agents, agentSnippet(ids).agents);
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
        const row = { version: ctx.app.version, agents, catalog: data.filter(a => a.id.startsWith('aidrian-')) };
        appendFileSync(${JSON.stringify(path.join(dir, 'events'))}, JSON.stringify(row) + '\\n');
      });
    } };
  `);
}

export function verify(events, offers) {
  assert.equal(events.length, 1);
  const [{ version, agents }] = events;
  roleProofVersion(version);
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

export function verifyCatalog(actual) {
  const expected = readCatalog();
  assert.deepEqual(actual.map(a => a.id).sort(), Object.keys(expected).sort());
  for (const { id, permissions, mode, description, system, model } of actual) {
    assert.equal(model, undefined, `${id} must inherit the model`);
    const { permissions: declared, ...definition } = expected[id];
    assert.deepEqual({ mode, description, system }, definition);
    // Pin the isolated rule sequence, without interpreting resource patterns.
    const rules = permissions.filter(p => ['*', 'edit', 'shell', 'subagent'].includes(p.action));
    assert.deepEqual(rules, [{ action: '*', resource: '*', effect: 'allow' }, ...declared],
      `${id} must retain the fixture baseline followed by its packaged restrictions`);
  }
}

export function probe(managed = false) {
  const offers = [];
  const advertised = [];
  return {
    configure: (dir, write) => configure(dir, write, managed),
    calls: () => [['read', { path: 'marker.txt' }]],
    observe({ tools }, { root, index }) {
      // SHORTCUT: the offer suffices for catalog membership. Trace request kind and order independently
      // of tools to distinguish a title, an empty first primary request and a retry.
      const tool = tools?.find(t => t.function.name === 'subagent');
      if (root && !index && tool) {
        const lines = tool.function.description.split('\n');
        offers.push(lines.filter(line => line.includes('proof-')).sort());
        advertised.push(...lines.filter(line => line.startsWith('- aidrian-')));
      }
    },
    verify(_, events) {
      verify(events, offers);
      verifyCatalog(events[0].catalog);
      assert.deepEqual(advertised.sort(), events[0].catalog.map(a => `- ${a.id}: ${a.description}`).sort());
      return events[0].version;
    },
  };
}

function dispatchProbe(project = false, explicit = false, override = false) {
  const { turn, models } = dialogue(explicit, override);
  const snippet = agentSnippet(['aidrian-explorer']);
  const requests = [];
  const selected = [];
  return {
    models,
    configure(dir, write) {
      mkdirSync(path.join(dir, '.aidrian'), { recursive: true });
      const settings = { version: 1, state: { dir: path.join(dir, 'records') }, telemetry: { enabled: true } };
      if (project) settings.models = { opencode: { agents: { explorer: { model: 'localprobe/alternate' } } } };
      write('.aidrian/config.json', settings);
      const config = JSON.parse(readFileSync(path.join(dir, 'opencode.json')));
      if (project) {
        const cli = fileURLToPath(new URL('../plugins/aidrian/scripts/opencode-project-agents.mjs', import.meta.url));
        const output = execFileSync(process.execPath, [cli, dir, 'aidrian-explorer'], {
          cwd: dir, env: { HOME: dir, PATH: process.env.PATH }, encoding: 'utf8', timeout: 5000,
        });
        const exported = JSON.parse(output);
        assert.deepEqual(exported, { agents: { 'aidrian-explorer': { ...snippet.agents['aidrian-explorer'], model: 'localprobe/alternate' } } });
        config.agents = exported.agents;
      } else {
        mkdirSync(path.join(dir, 'config/opencode'), { recursive: true });
        write('config/opencode/opencode.json', snippet);
      }
      config.plugins.push(fileURLToPath(new URL('../plugins/aidrian/', import.meta.url)));
      write('opencode.json', config);
      for (const name of ['marker.txt', 'second.txt']) writeFileSync(path.join(dir, name), 'ok');
      writeFileSync(path.join(dir, 'server.mjs'), `
        import { appendFileSync } from 'node:fs';
        export default { id: 'identity-proof', async setup(ctx) {
          await ctx.tool.hook('execute.before', async ({ sessionID, tool, agent, input }) => {
            const row = [sessionID, tool, agent, input.sessionID];
            appendFileSync(${JSON.stringify(path.join(dir, 'events'))}, JSON.stringify(row) + '\\n');
          });
        } };
      `);
    },
    turn(body, rootPrompt) {
      const call = turn(body, rootPrompt);
      if (call) selected.push(body.model);
      if (call) requests.push(body.messages.some(m => m.role === 'system' &&
        typeof m.content === 'string' && m.content.includes(snippet.agents['aidrian-explorer'].system)));
      return call;
    },
    verify(_, events, load) {
      const root = events[0][0];
      const child = events[1][0];
      assert.notEqual(root, child);
      const read = [child, 'read', 'aidrian-explorer', null];
      assert.deepEqual(events, [[root, 'subagent', 'build', null], read, [root, 'subagent', 'build', child], read]);
      assert.deepEqual(requests, [false, true, false, true]);
      const initial = explicit ? 'second' : project ? 'alternate' : 'probe';
      assert.deepEqual(selected, ['probe', initial, 'probe', override ? 'second' : initial]);
      const rows = load('records/dispatch-log.jsonl').trim().split('\n').map(JSON.parse).filter(row => row.event === 'dispatch');
      assert.deepEqual(rows.map(row => [row.session_id, row.agent_type, row.main_thread, row.resumed]),
        [false, true].map(resumed => [root, 'aidrian-explorer', true, resumed]));
    },
  };
}

if (process.argv[1] === import.meta.filename) {
  const version = await run(probe());
  assert.equal(await run(probe(true)), version);
  console.log('JSON and managed Markdown exposed the full packaged catalog on the first primary request.');
  await run(dispatchProbe());
  if (process.argv.includes('--project')) {
    for (const args of [[true], [true, true], [true, false, true]]) await run(dispatchProbe(...args));
    console.log('Team defaults, dispatch overrides and resume overrides reached the local provider.');
  }
  console.log('The exported explorer received its instructions on dispatch and resume.');
  console.log(`OpenCode ${version}: explicit JSON respected project overrides and disables; global Markdown revived a global disable.`);
}
