import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { callHook } from '../plugins/aidrian/lib/hook-io.mjs';
import { handle } from '../plugins/aidrian/scripts/hook-agent-gates.mjs';
import { checkGuards } from '../scripts/opencode-evidence.mjs';
import { denial, guard, project, verifyIdentity } from '../scripts/opencode-agent-gates-proof.mjs';

const read = file => JSON.parse(readFileSync(new URL(file, import.meta.url)));
const fixture = verdict => read(`fixtures/hosts/opencode/agent-gates-${verdict}.json`).pre;
const root = 'ses_root';
const child = 'ses_child';

test('the agent gate follows the caller even when the file stays the same', async t => {
  checkGuards(read('../plugins/aidrian/opencode/routes.generated.json'), [guard]);
  const cwd = mkdtempSync(path.join(tmpdir(), 'agent-gates-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  project(cwd);
  const env = { ...process.env, HOME: cwd, XDG_STATE_HOME: path.join(cwd, 'state') };
  for (const verdict of ['refusal', 'control']) {
    const pre = fixture(verdict);
    assert.equal(pre.agent_id, verdict === 'refusal' ? '<agent>' : undefined);
    assert.equal(pre.agent_type, undefined);
    assert.equal(pre.tool_name, 'write');
    for (const agent_id of [child, undefined]) {
      const result = await callHook(handle, { ...pre, cwd, session_id: root, agent_id }, { cwd, env });
      assert.equal(result.status, agent_id ? 2 : 0);
      if (agent_id) assert.match(result.stderr, denial);
      else assert.equal(result.stderr, '');
    }
  }
});

test('root, dispatch and child identities must agree with the hook payloads', () => {
  const events = [
    { sessionID: root, session: root, tool: 'write', agent: 'build', id: 'call_root_0' },
    { sessionID: root, session: root, tool: 'subagent', agent: 'build', id: 'call_root_1' },
    { sessionID: child, session: child, parent: root, tool: 'write', agent: 'general', id: 'call_child_0' },
  ];
  const rows = [{ ...fixture('control'), session_id: root },
    { tool_name: 'subagent', session_id: root, opencode: { version: fixture('control').opencode.version } },
    { ...fixture('refusal'), session_id: root, agent_id: child }];
  verifyIdentity(events, rows, '<cwd>');
  const current = rows.map(row => ({ ...row, opencode: { ...row.opencode, version: '2.6.6' } }));
  verifyIdentity(events, current, '<cwd>');
  for (const i of [1, 2]) assert.throws(() => verifyIdentity(events, current.with(i, rows[i]), '<cwd>'));
  for (const change of [{ agent_id: root }, { session_id: child }, { agent_type: 'general' }]) {
    assert.throws(() => verifyIdentity(events, rows.with(2, { ...rows[2], ...change }), '<cwd>'));
  }
  assert.throws(() => verifyIdentity(events.with(2, { ...events[2], parent: child }), rows, '<cwd>'));
});
