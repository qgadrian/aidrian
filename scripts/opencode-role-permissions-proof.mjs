import './test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { agentSnippet } from '../plugins/aidrian/opencode/agent-export.mjs';
import { isProofEntry } from './opencode-embedded-history-proof.mjs';
import { run } from './opencode-identity-proof.mjs';
import { proofVersion } from './opencode-proof-version.mjs';

// One role per permission pattern the packaged catalog has. test/opencode-role-permissions.test.mjs derives the
// patterns from the catalog and fails when one has no role here, so a seventh pattern cannot pass unprobed.
export const roles = ['explorer', 'backend-developer', 'harness-mechanic', 'architect', 'code-reviewer', 'product-manager'];
const actions = ['edit', 'shell', 'subagent'];
const inputs = {
  read: { path: 'marker.txt' },
  edit: { path: 'marker.txt', oldString: 'before', newString: 'after' },
  shell: { command: 'printf role-ok' },
  subagent: { agent: 'general', description: 'Read marker', prompt: 'LEAF_READ' },
};

function restrictions(role) {
  const { permissions } = agentSnippet([role]).agents[role];
  const denied = permissions.map(rule => {
    assert.deepEqual(rule, { action: rule.action, resource: '*', effect: 'deny' });
    assert.ok(actions.includes(rule.action));
    return rule.action;
  });
  return denied;
}

export function verify(role, offered, events, marker) {
  const denied = restrictions(role);
  const expected = actions.filter(action => !denied.includes(action));
  assert.ok(offered.length >= expected.length + 2);
  for (const turn of offered) assert.deepEqual(turn, expected);
  const final = expected.includes('edit') ? 'after\n' : 'before\n';
  const [root, child] = events;
  const version = proofVersion(root.version);
  const ids = [root.id, child.id];
  const rows = [{ agent: 'build', tool: 'subagent', id: root.id, target: role, outputID: child.id }];
  for (const tool of ['read', ...expected]) {
    const row = { agent: role, tool, id: child.id, parent: root.id };
    if (tool === 'read') Object.assign(row, { path: 'marker.txt', content: 'before\n' });
    if (tool === 'shell') Object.assign(row, { exit: 0, output: 'role-ok' });
    if (tool === 'subagent') {
      const leaf = events.at(-1).id;
      ids.push(leaf);
      Object.assign(row, { target: 'general', outputID: leaf });
    }
    rows.push(row);
  }
  if (ids.length === 3) rows.push({ agent: 'general', tool: 'read', id: ids[2], parent: child.id,
    path: 'marker.txt', content: final });
  for (const id of ids) assert.match(id, /^ses_[a-zA-Z0-9]+$/u);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(events, rows.map(row => ({ ...row, sessionID: row.id, version, status: 'completed' })));
  assert.equal(marker, final);
  return { version, role, unavailable: denied, completed: expected };
}

async function trial(role) {
  const denied = restrictions(role);
  const offered = [];
  return run({
    configure(dir, write) {
      const config = JSON.parse(readFileSync(join(dir, 'opencode.json')));
      write('opencode.json', { ...config, ...agentSnippet([role]) });
      writeFileSync(join(dir, 'marker.txt'), 'before\n');
      writeFileSync(join(dir, 'server.mjs'), `
        import { appendFileSync } from 'node:fs';
        export default { id: 'permissions-proof', async setup(ctx) {
          await ctx.tool.hook('execute.after', async ({ agent, sessionID, tool, input, result, status }) => {
            const session = await ctx.session.get({ sessionID });
            const row = { agent, sessionID, tool, status, version: ctx.app.version,
              id: session.id, parent: session.parentID, target: input.agent };
            if (tool === 'read') Object.assign(row, { path: input.path, content: result?.output?.content });
            if (tool === 'subagent') row.outputID = result?.output?.sessionID;
            if (tool === 'shell') Object.assign(row, { exit: result?.output?.exitCode, output: result?.output?.output });
            appendFileSync(${JSON.stringify(join(dir, 'events'))}, JSON.stringify(row) + '\\n');
          });
        } };
      `);
    },
    turn({ tools = [], messages }, root) {
      const prompt = JSON.stringify(messages.findLast(m => m.role === 'user')?.content) ?? '';
      const has = name => tools.some(t => t.function?.name === name);
      const index = messages.filter(m => m.role === 'tool').length;
      if (prompt.includes(root) && !index && has('subagent')) {
        return ['subagent', { agent: role, description: 'Check role', prompt: 'ROLE_READ' }, 'call_root'];
      }
      if (prompt.includes('LEAF_READ') && !index && has('read')) return ['read', inputs.read, 'call_leaf'];
      if (!messages.some(m => m.role === 'user' && JSON.stringify(m.content)?.includes('ROLE_READ'))) return;
      offered.push(actions.filter(has));
      const name = ['read', ...offered[0]][index];
      if (name && has(name) && !denied.includes(name)) return [name, inputs[name], `call_role_${index}`];
    },
    verify(_, events, load) {
      return verify(role, offered, events, load('marker.txt'));
    },
  });
}

if (isProofEntry(import.meta)) {
  for (const role of roles) {
    try {
      console.log(await trial(`aidrian-${role}`));
    } catch {
      console.error(`OpenCode ${role}: private run or permission evidence failed.`);
      process.exitCode = 1;
    }
  }
}
