// Opt-in only. Reuse the standalone identity probe's loopback provider and private home.
import assert from 'node:assert/strict';
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { dispatch, run } from './opencode-identity-proof.mjs';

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

export function verifyIdentity(events, rows, cwd) {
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
  assert.equal(rows[1].tool_name, 'subagent');
  assert.equal(rows[1].session_id, root);
  for (const [index, verdict] of [[0, 'control'], [2, 'refusal']]) {
    const file = new URL(`../test/fixtures/hosts/opencode/agent-gates-${verdict}.json`, import.meta.url);
    const { pre } = JSON.parse(readFileSync(file));
    assert.deepEqual(rows[index], { ...pre, cwd, session_id: root, ...(index ? { agent_id: child } : {}) });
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
  verifyIdentity(events, lines('calls'), dir);
  assert.deepEqual(lines('trace').map(({ step, script, status }) => [step, script, status]), [
    ['setup', undefined, 2], ['run', guard.script, 0], ['run', guard.script, 0], ['run', guard.script, 2], ['refuse', undefined, 'hook'],
  ]);
  assert.equal(results.root, 'Created file successfully: allowed.md');
  assert.match(JSON.parse(results.child).error.message, denial);
  assert.equal(read('allowed.md'), 'probe\n');
  assert.equal(lstatSync(path.join(dir, 'refused.md'), { throwIfNoEntry: false }), undefined);
  console.log('OpenCode agent gates: root write permitted, child write refused.');
}

if (process.argv[1] === import.meta.filename) run({ configure, calls, verify }).catch(() => {
  console.error('OpenCode agent gate proof failed.');
  process.exitCode = 1;
});
