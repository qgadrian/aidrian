// Opt-in only. The generated agent and the sole test route live in a disposable standalone project.
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { dispatch, run } from './opencode-identity-proof.mjs';
import { proofVersion } from './opencode-proof-version.mjs';

const plugin = new URL('../plugins/aidrian/', import.meta.url);
const script = 'hook-agent-pre.mjs';
const agent = 'aidrian-explorer';
const read = { path: 'marker.txt' };
const nextRead = { path: 'second.txt' };
const followPrompt = 'Check resumed explorer';
const definition = new URL(`opencode/agents/${agent}.md`, plugin);
const instructions = readFileSync(definition, 'utf8').split('\n---\n')[1].trim();
assert.ok(instructions.length > 0);
const input = explicit => ({ ...dispatch, agent, ...(explicit ? { model: 'localprobe/second' } : {}) });
const follow = (override, sessionID) => ({ ...input(override), sessionID, prompt: followPrompt });

function configure(dir, write) {
  mkdirSync(path.join(dir, '.opencode/agents'), { recursive: true });
  copyFileSync(definition, path.join(dir, `.opencode/agents/${agent}.md`));
  mkdirSync(path.join(dir, '.aidrian'));
  write('.aidrian/config.json', { version: 1, models: { opencode: { agents: { explorer: { model: 'localprobe/alternate' } } } } });
  writeFileSync(path.join(dir, read.path), 'ok');
  writeFileSync(path.join(dir, nextRead.path), 'ok');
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

export function verify(explicit, events, requests, trace, override = false) {
  const root = events[0].sessionID;
  const child = events[1].sessionID;
  for (const id of [root, child]) assert.match(id, /^ses_[a-zA-Z0-9]+$/u);
  assert.notEqual(root, child);
  const version = proofVersion(events[0].version);
  assert.deepEqual(events, [
    { version, sessionID: root, id: root, tool: 'subagent', agent: 'build', input: input(explicit) },
    { version, sessionID: child, id: child, parentID: root, tool: 'read', agent, input: read },
    { version, sessionID: root, id: root, tool: 'subagent', agent: 'build', input: follow(override, child) },
    { version, sessionID: child, id: child, parentID: root, tool: 'read', agent, input: nextRead },
  ]);
  assert.deepEqual(trace.filter(row => row.step === 'run').map(row => [row.script, row.status]), [[script, 0], [script, 0]]);
  // OpenCode prefixes the first prompt with a child-session notice.
  assert.ok(requests[1].prompt.endsWith(dispatch.prompt));
  assert.ok(!requests[1].prompt.includes(followPrompt));
  assert.deepEqual(requests, [
    { caller: 'root', model: 'probe', generated: false },
    { caller: 'child', model: explicit ? 'second' : 'alternate', generated: true, prompt: requests[1].prompt },
    { caller: 'root', model: 'probe', generated: false },
    { caller: 'child', model: explicit || override ? 'second' : 'alternate', generated: true, prompt: followPrompt },
  ]);
}

export function probe(explicit, override = false) {
  const requests = [];
  return {
    configure,
    models: { alternate: { name: 'alternate', tool_call: true }, second: { name: 'second', tool_call: true } },
    turn({ model, messages, tools }, rootPrompt) {
      const at = messages.findLastIndex(m => m.role === 'user');
      if (at < 0 || messages.slice(at + 1).some(m => m.role === 'tool')) return;
      const text = messages[at].content;
      const has = name => tools?.some(t => t.function?.name === name);
      const generated = messages.some(m => m.role === 'system' && typeof m.content === 'string' && m.content.includes(instructions));
      const index = requests.length;
      if (index === 0 || index === 2) {
        const notice = JSON.stringify(text);
        const marker = index ? '<background-result' : rootPrompt;
        if (!has('subagent') || !notice.includes(marker)) return;
        const sessionID = notice.match(/ses_[a-zA-Z0-9]+/u)?.[0];
        if (index && !sessionID) return;
        requests.push({ caller: 'root', model, generated });
        const args = index ? follow(override, sessionID) : input(explicit);
        return ['subagent', args, `call_${index}`];
      }
      if (index > 3 || !has('read') || typeof text !== 'string') return;
      requests.push({ caller: 'child', model, generated, prompt: text });
      const file = index === 1 ? read : nextRead;
      return ['read', file, `call_${index}`];
    },
    verify(_, events, load) {
      verify(explicit, events, requests, load('trace').trim().split('\n').map(JSON.parse), override);
      return events[0].version;
    },
  };
}

if (process.argv[1] === import.meta.filename) {
  try {
    const version = await run(probe(false));
    assert.equal(await run(probe(true)), version);
    assert.equal(await run(probe(false, true)), version);
    console.log(`OpenCode ${version}: explorer identity, instructions, prompts and models verified on dispatch and resume.`);
  } catch {
    console.error('OpenCode agent defaults proof failed.');
    process.exitCode = 1;
  }
}
