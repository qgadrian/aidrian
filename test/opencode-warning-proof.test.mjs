import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { nextCall } from '../scripts/opencode-warning-proof.mjs';

const success = 'Created file successfully: sample.md';
const warning = `The write adds 1 term(s) the project's terms file warns about; use the replacements in a follow-up edit:
  sample.md:1: "guest" -> use "visitor" [probe]`;
const write = { role: 'tool', tool_call_id: 'call_1', content: `${success}\n${warning}` };
const control = { role: 'tool', tool_call_id: 'call_2', content: 'control' };

test('the warning stays on the original result across model requests', () => {
  assert.deepEqual(nextCall({ messages: [] }, 0), ['write', { path: 'sample.md', content: 'guest\n' }]);
  assert.deepEqual(nextCall({ messages: [write] }, 1), ['shell', { command: 'printf control' }]);
  assert.equal(nextCall({ messages: [write, control] }, 2), null);
});

test('reject missing, duplicated, misplaced or misattributed warnings', () => {
  for (const messages of [
    [{ ...write, content: success }, control],
    [write, { ...control, content: `control\n${warning}` }],
    [{ role: 'system', content: warning }, { ...write, content: success }, control],
    [{ ...write, tool_call_id: 'call_2' }, control],
    [write, { ...control, content: '' }],
  ]) assert.throws(() => nextCall({ messages }, 2), assert.AssertionError);
});
