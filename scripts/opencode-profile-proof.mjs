// Opt in with node scripts/opencode-profile-proof.mjs [--adaptive|--native].
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { run } from './opencode-identity-proof.mjs';
import { failedStage } from './opencode-proof-stage.mjs';
import { probe as dialogue } from './opencode-agent-defaults-proof.mjs';
import { agentSnippet } from '../plugins/aidrian/opencode/agent-export.mjs';
import { coordinator } from '../plugins/aidrian/opencode/orchestration.mjs';

const explorer = 'aidrian-explorer';
const custom = 'fixture-specialist';
const frozen = 'localprobe/alternate';
const scenarios = {
  default: {},
  routed: { routed: true },
  deferred: { deferred: true },
  native: { native: true },
  changed: { native: true, changed: true },
  unnamed: { native: true, changed: true, unnamed: true },
  reloaded: { native: true, changed: true, reject: true },
  stale: { native: true, reject: true },
  unselected: { native: true, reject: true },
  matching: { explicit: frozen },
  mismatch: { explicit: 'localprobe/second', reject: true },
  alternative: { explicit: 'localprobe/second', alternative: true, target: 'second' },
  allowed: { adaptive: true, explicit: `${frozen}#high`, variant: 'high' },
  forbidden: { adaptive: true, explicit: `${frozen}#low`, reject: true },
};

function metadataFor(scenario) {
  // An ordinary root carries routing alone: no profile name, no consent key, nothing that could refuse a dispatch.
  if (scenario.routed) return { aidrianRouting: { profile: 'fixture', models: { [explorer]: { model: frozen } } } };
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
async function observe(ctx, metadata, applyChoices, record, confirm, change, prime) {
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
      // default_agent selects the tool caller but leaves session.agent unset. An unprimed root keeps both as the
      // host reports them, so the hook reads the host's own caller and stored agent rather than a scripted pair.
      if (prime) await ctx.session.switchAgent({ sessionID, agent });
      if (confirm) await confirm(metadata);
      await ctx.session.update({ sessionID, metadata });
      root = sessionID;
    }
    const session = await ctx.session.get({ sessionID });
    if (change) await change(input);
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
  const target = scenario.native ? custom : explorer;
  const metadata = metadataFor(scenario);
  if (scenario.native) {
    const [inspection, ...calls] = events;
    assert.equal(inspection.inspected, custom);
    assert.match(inspection.fingerprint, /^[a-f0-9]{64}$/u);
    events = calls;
    if (name !== 'unselected') {
      const fingerprint = name === 'stale' ? '0'.repeat(64) : inspection.fingerprint;
      metadata.aidrianNativeModels = { [custom]: { model: frozen, fingerprint } };
    }
  }
  const root = events[0]?.sessionID;
  assert.match(root, /^ses_[a-zA-Z0-9]+$/u);
  // An ordinary root is read as the host left it: its own caller, and no stored agent at all.
  const base = { tool: 'subagent', agent: scenario.routed ? 'build' : coordinator,
    storedAgent: scenario.routed ? null : coordinator, sessionID: root, metadata, target };
  const first = { ...base };
  if (scenario.explicit) first.before = scenario.explicit;
  if (scenario.reject) {
    assert.match(events[0].rejected, /profile|effort|variant/iu);
    if (scenario.native) assert.match(events[0].rejected, /missing role fixture-specialist/u);
    assert.deepEqual(events, [{ ...first, rejected: events[0].rejected }]);
    assert.deepEqual(requests, []);
    return;
  }
  const child = events[1]?.sessionID;
  assert.match(child, /^ses_[a-zA-Z0-9]+$/u);
  assert.notEqual(root, child);
  const model = { providerID: 'localprobe', id: scenario.target ?? 'alternate', variant: scenario.variant ?? 'default' };
  const read = { tool: 'read', agent: target, sessionID: child, parentID: root, model };
  if (scenario.changed) {
    assert.match(events[2]?.rejected ?? '', /changed native profile/u);
    const correction = { ...base, resume: child, rejected: events[2].rejected };
    if (scenario.unnamed) delete correction.target;
    assert.deepEqual(events, [{ ...first, after: frozen }, read, correction]);
    assert.deepEqual(requests, Array(2).fill({ model: model.id, explorer: true }));
    return;
  }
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
  const target = scenario.native ? custom : explorer;
  if (scenario.native) catalog[custom] = { mode: 'subagent', system: 'Synthetic native marker reader.' };
  models.alternate.variants = { high: {}, medium: {}, low: {} };
  return {
    models,
    configure(dir, write) {
      const config = JSON.parse(readFileSync(join(dir, 'opencode.json'), 'utf8'));
      config.default_agent = scenario.routed ? 'build' : coordinator;
      config.agents = {
        [coordinator]: { ...catalog['aidrian-orchestrator'], mode: 'primary' },
        [explorer]: catalog[explorer],
        ...(scenario.native && { [custom]: catalog[custom] }),
      };
      write('opencode.json', config);
      for (const file of ['marker.txt', 'second.txt']) writeFileSync(join(dir, file), 'ok');
      const source = new URL('../plugins/aidrian/opencode/orchestration.mjs', import.meta.url);
      writeFileSync(join(dir, 'server.mjs'), `
        import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
        import { applyChoices, nativeRoles, nativeConsent } from ${JSON.stringify(source)};
        import { readCatalog } from ${JSON.stringify(new URL('./agents.mjs', source))};
        const record = row => appendFileSync(${JSON.stringify(join(dir, 'events'))}, JSON.stringify(row) + '\\n');
        export default { id: 'identity-proof', async setup(ctx) {
          const catalog = readCatalog();
          const confirm = async metadata => {
            const { data } = await ctx.agent.list({});
            const role = nativeRoles(data, catalog).find(role => role.id === '${custom}');
            if (!role) throw new Error('Synthetic native specialist unavailable');
            const choice = nativeConsent(ctx.location.directory, role, { model: '${frozen}' });
            record({ inspected: role.id, fingerprint: choice.fingerprint });
            if (${name === 'stale'}) choice.fingerprint = '0'.repeat(64);
            if (${name !== 'unselected'}) metadata.aidrianNativeModels = { [role.id]: choice };
          };
          const change = async input => {
            if (!input.sessionID && ${name !== 'reloaded'}) return;
            const file = ${JSON.stringify(join(dir, 'opencode.json'))};
            const config = JSON.parse(readFileSync(file, 'utf8'));
            config.agents['${custom}'].system = 'Changed synthetic reader.';
            writeFileSync(file, JSON.stringify(config));
            for (let attempt = 0; attempt < 30; attempt++) {
              await new Promise(resolve => setTimeout(resolve, 100));
              const { data } = await ctx.agent.list({});
              if (data.some(role => role.id === '${custom}' && role.system === 'Changed synthetic reader.')) return;
            }
            throw new Error('No live reload observed');
          };
          await (${observe})(ctx, ${JSON.stringify(metadataFor(scenario))}, (context, event) => applyChoices(context, event, catalog), record, ${scenario.native ? 'confirm' : 'undefined'}, ${scenario.changed ? 'change' : 'undefined'}, ${!scenario.routed});
        } };
      `);
    },
    turn(body, rootPrompt) {
      const explorerPrompt = body.messages.some(m => m.role === 'system' &&
        typeof m.content === 'string' && m.content.includes(catalog[target].system));
      if (body.model !== 'probe' || explorerPrompt) requests.push({ model: body.model, explorer: explorerPrompt });
      const call = turn(body, rootPrompt);
      if (call?.[0] === 'subagent') call[1].agent = target;
      if (scenario.unnamed && call?.[1].sessionID) delete call[1].agent;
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
  assert.ok(!args.length || (args.length === 1 && ['--adaptive', '--native'].includes(args[0])));
  for (const [name, scenario] of Object.entries(scenarios)) {
    if (Boolean(scenario.adaptive) !== args.includes('--adaptive') || Boolean(scenario.native) !== args.includes('--native')) continue;
    try {
      await run(probe(name));
    } catch (error) {
      // A failed launch's own message holds the command and its output. A failed check shows only the fixture's values.
      const stage = failedStage(error);
      if (!stage) throw error;
      console.error(`Native profile dispatch failed: ${name}, at ${stage}.`);
      process.exitCode = 1;
      break;
    }
  }
}
