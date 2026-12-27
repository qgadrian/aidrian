// The verifier of the MCP permission probe (scripts/opencode-mcp-permission-proof.mjs), held without the host: the
// probe's own claim is that the installed OpenCode parses a generated definition carrying an MCP tool's rule and keeps
// that rule, in order, so the checks that would catch a host dropping, renaming or reordering it are checked here.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { expectedRules, verify } from '../scripts/opencode-mcp-permission-proof.mjs';

// What the host adds around a project role's own rules, as OpenCode 2.6.7 returned it for this repository's install.
const around = {
  before: [{ action: '*', resource: '*', effect: 'allow' }, { action: 'read', resource: '*.env', effect: 'ask' }],
  after: [{ action: 'browser', resource: '*', effect: 'deny' }],
};
const role = (permissions) => [{ id: 'other', mode: 'subagent', permissions: [] },
  { id: 'local-reviewer', mode: 'subagent', permissions: [...around.before, ...permissions, ...around.after] }];

test('the probe accepts the rules the mapping writes and nothing else', () => {
  const rules = expectedRules();
  assert.deepEqual(rules.at(-1), { action: 'supabase_execute_sql', resource: '*', effect: 'ask' });
  assert.deepEqual(verify(role(rules), rules), rules.at(-1));

  // A host that dropped the MCP rule, renamed it, changed its effect, or reordered the role's own rules.
  for (const broken of [
    rules.slice(0, -1),
    [...rules.slice(0, -1), { action: 'mcp__supabase__execute_sql', resource: '*', effect: 'ask' }],
    [...rules.slice(0, -1), { ...rules.at(-1), effect: 'allow' }],
    [rules[1], rules[0], ...rules.slice(2)],
  ]) {
    assert.throws(() => verify(role(broken), rules), assert.AssertionError, JSON.stringify(broken));
  }
  // A role the host did not read back at all, and one it read back as a primary mode.
  assert.throws(() => verify([{ id: 'other', mode: 'subagent', permissions: rules }], rules), /was not read back/u);
  assert.throws(() => verify(role(rules).map((each) => ({ ...each, mode: 'primary' })), rules), assert.AssertionError);
});
