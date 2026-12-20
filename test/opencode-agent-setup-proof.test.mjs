import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { verify } from '../scripts/opencode-agent-setup-proof.mjs';
import { agentSnippet } from '../plugins/aidrian/opencode/agent-export.mjs';

test('managed native proof detects changed roles, inheritance failures and revived disables', () => {
  const catalog = agentSnippet(['aidrian-orchestrator', 'aidrian-explorer']).agents;
  const agents = [
    { ...catalog['aidrian-orchestrator'], id: 'aidrian-coordinator', mode: 'primary' },
    { ...catalog['aidrian-explorer'], id: 'aidrian-explorer' },
  ];
  const requests = agents.map(({ id }) => ({ id, model: 'parent', instructions: true }));
  verify(agents, requests, false);
  verify(agents.slice(0, 1), requests.slice(0, 1), true);
  assert.throws(() => verify(agents, requests.slice(0, 1), true), assert.AssertionError);
  for (const patch of [{ system: 'changed' }, { mode: 'subagent' }, { model: 'parent' }]) {
    assert.throws(() => verify([{ ...agents[0], ...patch }, agents[1]], requests, false), assert.AssertionError);
  }
  for (const patch of [{ model: 'probe' }, { instructions: false }]) {
    assert.throws(() => verify(agents, [requests[0], { ...requests[1], ...patch }], false), assert.AssertionError);
  }
  agents[1].permissions.push({ action: '*', resource: '*', effect: 'allow' });
  assert.throws(() => verify(agents, requests, false), assert.AssertionError);
});
