import assert from 'node:assert/strict';
import { proofVersion } from './opencode-proof-version.mjs';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { run } from './opencode-identity-proof.mjs';
import { probe as defaults } from './opencode-agent-defaults-proof.mjs';

// Reuse the two-turn dialogue only. No aidrian hooks or model defaults run in this project.
export function probe(configured, first = false, resume = false) {
  const requests = [];
  const dialogue = defaults(false);
  const model = 'localprobe/probe';
  return {
    rootModel: 'probe#parent',
    configure(dir, write) {
      const { provider, plugins } = JSON.parse(readFileSync(path.join(dir, 'opencode.json')));
      const variants = ['parent', 'agent', 'explicit'].map(id => ({ id, body: { proof_variant: id } }));
      write('opencode.json', {
        plugins, agents: { worker: { mode: 'subagent', description: 'Check variants',
          ...(configured && { model: `${model}#agent` }) } },
        providers: { localprobe: { package: '@opencode/ai/providers/openai-compatible',
          settings: provider.localprobe.options, models: { probe: { name: 'probe', variants } } } },
      });
      for (const file of ['marker.txt', 'second.txt']) writeFileSync(path.join(dir, file), 'ok');
      writeFileSync(path.join(dir, 'server.mjs'), `
        import { appendFileSync } from 'node:fs';
        export default { id: 'identity-proof', async setup(ctx) {
          await ctx.tool.hook('execute.before', async ({ sessionID, tool, agent, input }) => {
            const row = [ctx.app.version, sessionID, tool, agent, input.sessionID];
            appendFileSync(${JSON.stringify(path.join(dir, 'events'))}, JSON.stringify(row) + '\\n');
          });
        } };
      `);
    },
    turn(body, rootPrompt) {
      const call = dialogue.turn(body, rootPrompt);
      if (!call) return;
      requests.push([body.model, body.proof_variant]);
      if (call[0] === 'subagent') {
        const args = call[1];
        args.agent = 'worker';
        const override = args.sessionID ? resume : first;
        if (override) args.model = `${model}#explicit`;
      }
      return call;
    },
    verify(_, events) {
      const version = proofVersion(events[0][0]);
      const root = events[0][1];
      const child = events[1][1];
      for (const id of [root, child]) assert.match(id, /^ses_[a-zA-Z0-9]+$/u);
      assert.notEqual(root, child);
      const dispatch = [version, root, 'subagent', 'build'];
      const read = [version, child, 'read', 'worker', null];
      assert.deepEqual(events, [[...dispatch, null], read, [...dispatch, child], read]);
      const initial = configured ? 'agent' : 'parent';
      const selected = first ? 'explicit' : initial;
      const resumed = resume ? 'explicit' : selected;
      assert.deepEqual(requests, ['parent', selected, 'parent', resumed].map(id => ['probe', id]));
      return `OpenCode ${version}: child ${selected}, resumed ${resumed}`;
    },
  };
}

if (process.argv[1] === import.meta.filename) {
  try {
    for (const args of [[false], [true], [true, true], [true, false, true]]) console.log(await run(probe(...args)));
  } catch {
    console.error('OpenCode variant proof failed.');
    process.exitCode = 1;
  }
}
