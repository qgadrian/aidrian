// Opt-in only. The generated agent and the sole test route live in a disposable standalone project.
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { dispatch, run } from './opencode-identity-proof.mjs';

const plugin = new URL('../plugins/aidrian/', import.meta.url);
const script = 'hook-agent-pre.mjs';
const agent = 'aidrian-explorer';
const read = { path: 'marker.txt' };
const definition = new URL(`opencode/agents/${agent}.md`, plugin);
const instructions = readFileSync(definition, 'utf8').split('\n---\n')[1].trim();
assert.ok(instructions.length > 0);
const input = explicit => ({ ...dispatch, agent, ...(explicit ? { model: 'localprobe/second' } : {}) });

function configure(dir, write) {
  mkdirSync(path.join(dir, '.opencode/agents'), { recursive: true });
  copyFileSync(definition, path.join(dir, `.opencode/agents/${agent}.md`));
  mkdirSync(path.join(dir, '.aidrian'));
  write('.aidrian/config.json', { version: 1, models: { opencode: { agents: { explorer: { model: 'localprobe/alternate' } } } } });
  writeFileSync(path.join(dir, read.path), 'ok');
  const routes = JSON.parse(readFileSync(new URL('opencode/routes.generated.json', plugin)));
  write('routes.json', routes.filter(route => route.script === script && route.event === 'PreToolUse'));
  writeFileSync(path.join(dir, 'server.mjs'), `
    import { setup } from ${JSON.stringify(new URL('opencode/bridge.mjs', plugin))};
    import { appendFileSync } from 'node:fs';
    export default { id: 'identity-proof', async setup(ctx) {
      await ctx.tool.hook('execute.before', async ({ sessionID, tool, agent, input }) => {
        const session = await ctx.session.get({ sessionID });
        const row = { version: ctx.app.version, sessionID, id: session.id, parentID: session.parentID, tool, agent, input };
        appendFileSync(${JSON.stringify(path.join(dir, 'events'))}, JSON.stringify(row) + '\\n');
      });
      return setup(ctx, { events: { PreToolUse: 'execute.before' }, routes: ${JSON.stringify(path.join(dir, 'routes.json'))} });
    } };
  `);
}

export function verify(explicit, events, requests, trace) {
  const root = events[0].sessionID;
  const child = events[1].sessionID;
  for (const id of [root, child]) assert.match(id, /^ses_[a-zA-Z0-9]+$/u);
  assert.notEqual(root, child);
  const version = '2.6.4';
  assert.deepEqual(events, [
    { version, sessionID: root, id: root, tool: 'subagent', agent: 'build', input: input(explicit) },
    { version, sessionID: child, id: child, parentID: root, tool: 'read', agent, input: read },
  ]);
  assert.deepEqual(trace.filter(row => row.step === 'run').map(row => [row.script, row.status]), [[script, 0]]);
  assert.deepEqual(requests, [
    { caller: 'root', model: 'probe', generated: false },
    { caller: 'child', model: explicit ? 'second' : 'alternate', generated: true },
  ]);
}

export function probe(explicit) {
  const requests = [];
  return {
    configure,
    models: { alternate: { name: 'alternate', tool_call: true }, second: { name: 'second', tool_call: true } },
    calls: child => child ? [['read', read]] : [['subagent', input(explicit)]],
    observe({ model, messages, tools }, { root, child, index }) {
      if (index || (!root && !child)) return;
      // The title request can carry the same prompt without the caller's tools.
      const tool = child ? 'read' : 'subagent';
      if (!tools?.some(t => t.function?.name === tool)) return;
      const generated = messages.some(m => m.role === 'system' && typeof m.content === 'string' && m.content.includes(instructions));
      requests.push({ caller: child ? 'child' : 'root', model, generated });
    },
    verify(_, events, load) {
      verify(explicit, events, requests, load('trace').trim().split('\n').map(JSON.parse));
    },
  };
}

if (process.argv[1] === import.meta.filename) {
  try {
    for (const explicit of [false, true]) await run(probe(explicit));
    console.log('OpenCode 2.6.4: generated explorer identity, configured model and explicit override verified.');
  } catch {
    console.error('OpenCode agent defaults proof failed.');
    process.exitCode = 1;
  }
}
