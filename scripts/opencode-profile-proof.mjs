// Opt in with node scripts/opencode-profile-proof.mjs [--adaptive].
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { run } from './opencode-identity-proof.mjs';
import { probe as dialogue } from './opencode-agent-defaults-proof.mjs';
import { agentSnippet } from '../plugins/aidrian/opencode/agent-export.mjs';
import { coordinator } from '../plugins/aidrian/opencode/orchestration.mjs';

const explorer = 'aidrian-explorer';
const frozen = 'localprobe/alternate';
const scenarios = {
  default: {},
  deferred: { deferred: true },
  matching: { explicit: frozen },
  mismatch: { explicit: 'localprobe/second', reject: true },
  alternative: { explicit: 'localprobe/second', alternative: true, target: 'second' },
  allowed: { adaptive: true, explicit: `${frozen}#high`, variant: 'high' },
  forbidden: { adaptive: true, explicit: `${frozen}#low`, reject: true },
};

function metadataFor(scenario) {
  const metadata = { coordinatorProfile: 'fixture', aidrianModels: { [explorer]: { model: frozen } } };
  if (scenario.deferred) {
    metadata.aidrianFutureModels = metadata.aidrianModels;
    metadata.aidrianModels = { 'aidrian-code-reviewer': { model: 'localprobe/probe' } };
  }
  if (scenario.alternative) metadata.modelAlternatives = { [explorer]: scenario.explicit };
  if (scenario.adaptive) {
    metadata.aidrianModels[explorer].effort = 'medium';
    metadata.aidrianEfforts = { [explorer]: ['medium', 'high'] };
  }
  return metadata;
}

// Serialized into the disposable plugin. Only the launch snapshot is supplied
// by the fixture. The real hook reads it back through the native session API.
async function observe(ctx, metadata, applyChoices, record) {
  let root;
  let rejected = false;
  // Catch even an unexpected child using the root model without the explorer prompt.
  await ctx.session.hook('http.request', ({ sessionID }) => {
    if (rejected && sessionID !== root) record({ unexpectedRequest: true });
  });
  await ctx.tool.hook('execute.before', async event => {
    const { tool, agent, sessionID, input } = event;
    if (tool === 'read') {
      const { parentID, model } = await ctx.session.get({ sessionID });
      record({ tool, agent, sessionID, parentID, model });
      return;
    }
    if (tool !== 'subagent') return;
    if (!root) {
      // default_agent selects the tool caller but leaves session.agent unset.
      await ctx.session.switchAgent({ sessionID, agent });
      await ctx.session.update({ sessionID, metadata });
      root = sessionID;
    }
    const session = await ctx.session.get({ sessionID });
    const row = { tool, agent, sessionID, storedAgent: session.agent ?? null, metadata: session.metadata, target: input.agent,
      before: input.model, resume: input.sessionID };
    try {
      await applyChoices(ctx, event);
    } catch (error) {
      rejected = true;
      record({ ...row, rejected: error.message });
      throw error;
    }
    record({ ...row, after: event.input.model, resumeAfter: event.input.sessionID });
  });
}

export function verify(name, events, requests) {
  const scenario = scenarios[name];
  const root = events[0]?.sessionID;
  assert.match(root, /^ses_[a-zA-Z0-9]+$/u);
  const base = { tool: 'subagent', agent: coordinator, storedAgent: coordinator, sessionID: root,
    metadata: metadataFor(scenario), target: explorer };
  const first = { ...base };
  if (scenario.explicit) first.before = scenario.explicit;
  if (scenario.reject) {
    assert.match(events[0].rejected, /profile|effort|variant/iu);
    assert.deepEqual(events, [{ ...first, rejected: events[0].rejected }]);
    assert.deepEqual(requests, []);
    return;
  }
  const child = events[1]?.sessionID;
  assert.match(child, /^ses_[a-zA-Z0-9]+$/u);
  assert.notEqual(root, child);
  const model = { providerID: 'localprobe', id: scenario.target ?? 'alternate', variant: scenario.variant ?? 'default' };
  const read = { tool: 'read', agent: explorer, sessionID: child, parentID: root, model };
  assert.deepEqual(events, [
    { ...first, after: scenario.explicit ?? frozen }, read,
    { ...base, resume: child, resumeAfter: child }, read,
  ]);
  // Each scripted read has one request to issue it and one to finish the turn.
  assert.deepEqual(requests, Array(4).fill({ model: model.id, explorer: true }));
}

function probe(name) {
  const scenario = scenarios[name];
  const { turn, models } = dialogue(false);
  const requests = [];
  const catalog = agentSnippet(['aidrian-orchestrator', explorer]).agents;
  models.alternate.variants = { high: {}, medium: {}, low: {} };
  return {
    models,
    configure(dir, write) {
      const config = JSON.parse(readFileSync(join(dir, 'opencode.json'), 'utf8'));
      config.default_agent = coordinator;
      config.agents = {
        [coordinator]: { ...catalog['aidrian-orchestrator'], mode: 'primary' },
        [explorer]: catalog[explorer],
      };
      write('opencode.json', config);
      for (const file of ['marker.txt', 'second.txt']) writeFileSync(join(dir, file), 'ok');
      const source = new URL('../plugins/aidrian/opencode/orchestration.mjs', import.meta.url);
      writeFileSync(join(dir, 'server.mjs'), `
        import { appendFileSync } from 'node:fs';
        import { applyChoices } from ${JSON.stringify(source)};
        import { readCatalog } from ${JSON.stringify(new URL('./agents.mjs', source))};
        const record = row => appendFileSync(${JSON.stringify(join(dir, 'events'))}, JSON.stringify(row) + '\\n');
        export default { id: 'identity-proof', async setup(ctx) {
          const catalog = readCatalog();
          await (${observe})(ctx, ${JSON.stringify(metadataFor(scenario))}, (context, event) => applyChoices(context, event, catalog), record);
        } };
      `);
    },
    turn(body, rootPrompt) {
      const explorerPrompt = body.messages.some(m => m.role === 'system' &&
        typeof m.content === 'string' && m.content.includes(catalog[explorer].system));
      if (body.model !== 'probe' || explorerPrompt) requests.push({ model: body.model, explorer: explorerPrompt });
      const call = turn(body, rootPrompt);
      if (call?.[0] === 'subagent' && !call[1].sessionID && scenario.explicit) {
        call[1].model = scenario.explicit;
      }
      return call;
    },
    verify(_, events) {
      verify(name, events, requests);
      console.log(`Native profile dispatch verified: ${name}`);
    },
  };
}

if (process.argv[1] === import.meta.filename) {
  const args = process.argv.slice(2);
  assert.ok(!args.length || (args.length === 1 && args[0] === '--adaptive'));
  for (const [name, scenario] of Object.entries(scenarios)) {
    if (Boolean(scenario.adaptive) === args.includes('--adaptive')) await run(probe(name));
  }
}
