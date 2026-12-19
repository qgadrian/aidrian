import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { verify } from '../scripts/opencode-mcp-proof.mjs';

const { events } = JSON.parse(readFileSync(new URL('./fixtures/opencode-mcp-identity.json', import.meta.url), 'utf8'));

test('only the repaired MCP call lacks before-hook identity, despite both calls reporting Code Mode', () => {
  const info = { name: 'save_issue', options: { namespace: 'linear' } };
  assert.deepEqual(events, [info, info, null, info].map((identity, i) => ({
    hook: i % 2 ? 'execute.after' : 'execute.before', tool: 'linear_save_issue', codemode: true, info: identity,
  })));
  verify(events, [true, true]);
});

test('the MCP proof rejects lost callbacks, identity drift and missing server results', () => {
  const changed = structuredClone(events);
  changed[0].info.options.namespace = 'other';
  for (const rows of [events.slice(1), changed, events.toReversed()]) {
    assert.throws(() => verify(rows, [true, true]), assert.AssertionError);
  }
  for (const results of [[], [true], [false, true], [true, false]]) {
    assert.throws(() => verify(events, results), assert.AssertionError);
  }
});
