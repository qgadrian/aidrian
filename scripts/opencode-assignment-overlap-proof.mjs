import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { coordinator } from '../plugins/aidrian/opencode/orchestration.mjs';
import { observer, trial } from './opencode-assignment-proof.mjs';
import { isProofEntry, runEmbedded } from './opencode-embedded-history-proof.mjs';
import { overlapGate } from './opencode-root-correlation-proof.mjs';

async function run(OpenCode, modes, prompt) {
  const location = { directory: process.cwd() };
  const roots = [], events = [];
  const ready = Promise.withResolvers();
  const host = await OpenCode.create({ plugins: [{ id: 'assignment-overlap', async setup(ctx) {
    await observer(ctx, event => events.push(event));
    await ctx.session.hook('http.request', async ({ request, sessionID }) => {
      const { parentID } = await ctx.session.get({ sessionID });
      const root = roots.find(r => r.id === (parentID ?? sessionID));
      request.headers.set('x-root-mode', root.mode);
      request.headers.set('x-correlation', root.correlation);
    });
    ready.resolve();
  }}] });
  try {
    for (const mode of modes) {
      const session = await host.sessions.create({ location, agent: mode });
      assert.equal(session.location.directory, location.directory);
      assert.ok(session.parentID == null);
      roots.push({ id: session.id, mode, correlation: crypto.randomUUID() });
    }
    await host.plugin.list({ location });
    const timer = setTimeout(() => ready.reject(Error('Observer timeout')), 5000);
    await ready.promise.finally(() => clearTimeout(timer));
    await Promise.all(roots.map(async ({ id: sessionID, mode: agent }) => {
      await host.sessions.prompt({ sessionID, agent, text: prompt });
      for (let i = 0; i < 200; i++) {
        if (events.some(e => e.sessionID === sessionID && e.path)) {
          const { data } = await host.message.list({ sessionID, order: 'asc', limit: 100 });
          if (data.at(-1)?.type === 'idle') {
            assert.equal(data.at(-1).outcome, 'succeeded');
            return;
          }
        }
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      throw Error(`Missing final idle for ${agent}: ${JSON.stringify(events)}`);
    }));
    return { roots, events };
  } finally {
    await host.close();
  }
}

export function verifyOverlap({ roots, events }, pair, probes) {
  assert.deepEqual(roots.map(r => r.mode), ['build', coordinator]);
  assert.deepEqual(roots.map(r => r.correlation).sort(), pair.toSorted());
  const ids = [...roots.map(r => r.id), ...events.filter(e => e.child).map(e => e.child)];
  assert.equal(new Set(ids).size, 6);
  assert.equal(events.length, 6);
  for (const { id, mode } of roots) probes.get(mode).check(events.filter(e => e.sessionID === id));
}

if (isProofEntry(import.meta)) {
  const gate = overlapGate();
  const probes = new Map([
    ['build', trial('build', ['AMBER17', 'BLUE42'], gate)],
    [coordinator, trial(coordinator, ['JADE23', 'RED81'], gate)],
  ]);
  const provider = () => createServer((req, res) => {
    const probe = probes.get(req.headers['x-root-mode']);
    if (!probe) return res.writeHead(400).end();
    return probe.handle(req, res);
  });
  await runEmbedded((dir, cwd) => {
    for (const probe of probes.values()) probe.prepare(cwd);
    const { config, prompt } = probes.get(coordinator);
    const program = `
      import assert from 'node:assert/strict';
      import { readFileSync } from 'node:fs';
      import { OpenCode } from '@opencode/sdk';
      assert.equal(JSON.parse(readFileSync('../node_modules/@opencode/sdk/package.json', 'utf8')).version, '2.6.6');
      ${observer}
      ${run}
      console.log(JSON.stringify(await run(OpenCode, ${JSON.stringify([...probes.keys()])}, ${JSON.stringify(prompt)})));
    `;
    return { program, agents: config.agents, limit: { context: 64000, output: 4096 },
      check(result) {
        verifyOverlap(result, gate.evidence(), probes);
        console.log('SDK 2.6.6: overlapping root requests, four distinct children, two successful final idles.');
      } };
  }, { provider }).finally(() => gate.close());
}
