// Opt-in only. Reuse the standalone identity probe's loopback provider and private home. `--capture` writes the root
// write and the child write of the default run as the `agent-gates` pair; `--patch` runs the mixed patch and writes none.
import assert from 'node:assert/strict';
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { dispatch, run } from './opencode-identity-proof.mjs';

import { proofVersion } from './opencode-proof-version.mjs';
import { capturePair } from './opencode-proof-stage.mjs';
import { setupSteps } from './opencode-setup-trace.mjs';

const capturing = process.argv[1] === import.meta.filename && process.argv.includes('--capture');
if (capturing && process.argv.includes('--patch')) throw new Error('--capture writes the pair of the default run alone');
// The setup routes the agent gates and no session start, so it publishes no receipt, and says why: `start`.
export const GATES_SETUP = setupSteps(2, 'start');

const lib = new URL('../plugins/aidrian/', import.meta.url);
export const guard = { event: 'PreToolUse', script: 'hook-agent-gates.mjs', fixture: 'agent-gates' };
export const denial = /blocked for a subagent.*agents\.reviewer\.deny has "Write".*held to the gates of every agents entry/su;
export function project(dir) {
  mkdirSync(path.join(dir, '.aidrian'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, agents: { reviewer: { deny: ['Write'] } } }));
}

function configure(dir, write) {
  project(dir);
  const routes = JSON.parse(readFileSync(new URL('opencode/routes.generated.json', lib)));
  write('routes.json', routes.filter(r => r.event === guard.event && r.script === guard.script));
  writeFileSync(path.join(dir, 'server.mjs'), `
    import { setup } from ${JSON.stringify(new URL('opencode/bridge.mjs', lib))};
    import { spawn } from 'node:child_process';
    import { appendFileSync } from 'node:fs';
    const record = (file, data) => appendFileSync(${JSON.stringify(dir)} + '/' + file, JSON.stringify(data) + '\\n');
    function capture(...args) {
      const child = spawn(...args);
      const end = child.stdin.end.bind(child.stdin);
      child.stdin.end = (data, ...rest) => {
        record('calls', JSON.parse(data));
        return end(data, ...rest);
      };
      return child;
    }
    export default { id: 'identity-proof', async setup(ctx) {
      await ctx.tool.hook('execute.before', async ({ sessionID, tool, agent, id }) => {
        const session = await ctx.session.get({ sessionID });
        record('events', { sessionID, session: session.id, parent: session.parentID, tool, agent, id });
      });
      return setup(ctx, { spawn: capture, guards: [${JSON.stringify(guard)}], routes: ${JSON.stringify(path.join(dir, 'routes.json'))} });
    } };
  `);
}

// The pair as the fixtures hold it: the child's write, which the gates refuse, then the root's, which they allow. Each
// is the call the probe sent, in the shape the bridge sends a write, with its folder and both sessions replaced.
export function gatesPair(rows, cwd, root, child) {
  const version = proofVersion(rows[0].opencode.version);
  return [[2, 'refused.md', 'call_child_0'], [0, 'allowed.md', 'call_root_0']].map(([index, file, id]) => {
    const { cwd: at, session_id: session, agent_id: agent, ...payload } = rows[index];
    assert.ok(at === cwd && session === root && agent === (index ? child : undefined));
    assert.deepEqual(payload, { hook_event_name: 'PreToolUse', opencode: { version, info: {} }, tool_name: 'write',
      tool_input: { path: file, content: 'probe\n' }, tool_use_id: id });
    return { ...payload, session_id: '<session>', cwd: '<cwd>', ...(index ? { agent_id: '<agent>' } : {}) };
  });
}

export function verifyIdentity(events, rows, cwd, pair) {
  const root = events[0].sessionID;
  const child = events[2].sessionID;
  for (const id of [root, child]) assert.match(id, /^ses_[a-zA-Z0-9]+$/u);
  assert.notEqual(root, child);
  assert.deepEqual(events, [
    { sessionID: root, session: root, tool: 'write', agent: 'build', id: 'call_root_0' },
    { sessionID: root, session: root, tool: 'subagent', agent: 'build', id: 'call_root_1' },
    { sessionID: child, session: child, parent: root, tool: 'write', agent: 'general', id: 'call_child_0' },
  ]);
  assert.equal(rows.length, 3);
  const version = proofVersion(rows[0].opencode.version);
  assert.equal(rows[1].opencode.version, version);
  assert.equal(rows[1].tool_name, 'subagent');
  assert.equal(rows[1].session_id, root);
  for (const [index, verdict] of [[0, 'control'], [2, 'refusal']]) {
    const file = new URL(`../test/fixtures/hosts/opencode/agent-gates-${verdict}.json`, import.meta.url);
    const { pre } = pair ? { pre: pair[verdict === 'refusal' ? 0 : 1] } : JSON.parse(readFileSync(file));
    assert.deepEqual(rows[index], { ...pre, opencode: { ...pre.opencode, version }, cwd, session_id: root, ...(index ? { agent_id: child } : {}) });
  }
}

const results = {};
function calls(child, tools) {
  if (tools.length === 1) results[child ? 'child' : 'root'] = tools[0].content;
  const write = ['write', { path: child ? 'refused.md' : 'allowed.md', content: 'probe\n' }];
  return child ? [write] : [write, ['subagent', dispatch]];
}

function verify(dir, events, read) {
  const lines = name => read(name).trim().split('\n').map(JSON.parse);
  const pair = capturing ? gatesPair(lines('calls'), dir, events[0].sessionID, events[2].sessionID) : undefined;
  verifyIdentity(events, lines('calls'), dir, pair);
  assert.deepEqual(lines('trace').map(({ step, script, status }) => [step, script, status]), [
    ...GATES_SETUP, ['run', guard.script, 0], ['run', guard.script, 0], ['run', guard.script, 2], ['refuse', undefined, 'hook'],
  ]);
  assert.equal(results.root, 'Created file successfully: allowed.md');
  assert.match(JSON.parse(results.child).error.message, denial);
  assert.equal(read('allowed.md'), 'probe\n');
  assert.equal(lstatSync(path.join(dir, 'refused.md'), { throwIfNoEntry: false }), undefined);
  if (pair) {
    const outcomes = { refusal: 'Standalone child write. Exit 2, the strictest agent rule delivered and refused.md absent.',
      control: 'Standalone root write. Exit 0, allowed.md created.' };
    capturePair(guard.fixture, guard.script, pair, 'scripts/opencode-agent-gates-proof.mjs --capture', (verdict) =>
      `${outcomes[verdict]} Scripted loopback model; bridge hook stdin with cwd and session ids replaced.`);
  }
  console.log('OpenCode agent gates: root write permitted, child write refused.');
}

// The local gpt-5 model name selects OpenCode's patch tool instead of edit and write.
function patchProbe() {
  const replies = [];
  const update = '*** Update File: existing.md\n@@\n-before\n+';
  return {
    rootModel: 'gpt-5', models: { 'gpt-5': { name: 'gpt-5', tool_call: true } },
    configure(dir, write) {
      configure(dir, write);
      write('.aidrian/config.json', { version: 1, agents: { main: { deny: ['Write'] } } });
      writeFileSync(path.join(dir, 'existing.md'), 'before\n');
    },
    calls(child, tools) {
      assert.equal(child, false);
      if (tools.length === 2) replies.push(...tools.map(tool => tool.content));
      return ['blocked\n*** Add File: refused.md\n+blocked', 'allowed'].map(change =>
        ['patch', { patchText: `*** Begin Patch\n${update}${change}\n*** End Patch` }]);
    },
    verify(dir, events, read) {
      const rows = read('calls').trim().split('\n').map(JSON.parse);
      assert.equal(rows.length, 2);
      assert.equal(rows[1].opencode.version, proofVersion(rows[0].opencode.version));
      assert.deepEqual(events.map(event => event.tool), ['patch', 'patch']);
      assert.deepEqual(read('trace').trim().split('\n').map(JSON.parse).map(({ step, script, status }) => [step, script, status]), [
        ...GATES_SETUP, ['run', guard.script, 2], ['refuse', undefined, 'hook'], ['run', guard.script, 0],
      ]);
      assert.equal(replies.length, 2);
      assert.match(JSON.parse(replies[0]).error.message, /agents\.main\.deny has "Write".*adds a file/su);
      assert.match(replies[1], /Success.*existing\.md/su);
      assert.equal(read('existing.md'), 'allowed\n');
      assert.equal(lstatSync(path.join(dir, 'refused.md'), { throwIfNoEntry: false }), undefined);
      console.log('OpenCode agent gates: mixed patch refused, update alone permitted.');
    },
  };
}

if (process.argv[1] === import.meta.filename) run(process.argv.includes('--patch') ? patchProbe() : { configure, calls, verify }).catch(() => {
  console.error('OpenCode agent gate proof failed.');
  process.exitCode = 1;
});
