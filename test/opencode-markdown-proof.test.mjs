import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nextCall } from '../scripts/opencode-markdown-proof.mjs';

const [tool, long] = nextCall({ messages: [] }, 0);
const success = 'Created file successfully: long.md';
const warning = `The write to long.md succeeded; do not repeat it. 1 line(s) you wrote exceed 100 characters:
  long.md:3: ${long.content.split('\n')[2].length} characters
Fix those lines with a follow-up edit: break at sentence boundaries, one sentence per line, never inside a backtick span or a link.`;
const first = { role: 'tool', tool_call_id: 'call_1', content: `${success}\n${warning}` };
const clean = { role: 'tool', tool_call_id: 'call_2', content: 'Created file successfully: clean.md' };

test('the model requests a clean write after receiving the long line diagnosis', () => {
  assert.equal(tool, 'write');
  assert.equal(long.path, 'long.md');
  assert.ok(long.content.split('\n')[2].length > 100);
  const [name, control] = nextCall({ messages: [first] }, 1);
  assert.equal(name, 'write');
  assert.equal(control.path, 'clean.md');
  assert.ok(control.content.length < 100);
  assert.equal(nextCall({ messages: [first, clean] }, 2), null);
});

test('only feedback on the successful write result counts', () => {
  const silent = { ...first, content: success };
  assert.throws(() => nextCall({ messages: [{ ...first, content: `${first.content}\n${warning}` }] }, 1));
  assert.throws(() => nextCall({ messages: [silent, { role: 'system', content: warning }] }, 1));
  assert.throws(() => nextCall({ messages: [{ ...first, content: warning }] }, 1));
  assert.throws(() => nextCall({ messages: [{ ...first, tool_call_id: 'call_2' }] }, 1));
  assert.throws(() => nextCall({ messages: [first, { ...clean, content: `${clean.content}\n${warning}` }] }, 2));
  assert.throws(() => nextCall({ messages: [first] }, 2));
});
