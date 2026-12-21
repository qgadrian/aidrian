import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { nextCall, verifyFiles } from '../scripts/opencode-markdown-proof.mjs';

const [tool, long] = nextCall({ messages: [] }, 0);
const success = 'Created file successfully: long.md';
const warning = `The write to long.md succeeded; do not repeat it. 1 line(s) you wrote exceed 100 characters:
  long.md:3: ${long.content.split('\n')[2].length} characters
Fix those lines with a follow-up edit: break at sentence boundaries, one sentence per line, never inside a backtick span or a link.`;
const first = { role: 'tool', tool_call_id: 'call_1', content: `${success}\n${warning}` };
const clean = { role: 'tool', tool_call_id: 'call_2', content: 'Created file successfully: clean.md' };
const edited = { role: 'tool', tool_call_id: 'call_3', content: 'Edited long.md (1 replacement)' };
const wrapped = Array(8).fill('A synthetic sentence.').join('\n');

test('the model requests a clean write after receiving the long line diagnosis', () => {
  assert.equal(tool, 'write');
  assert.equal(long.path, 'long.md');
  assert.ok(long.content.split('\n')[2].length > 100);
  const [name, control] = nextCall({ messages: [first] }, 1);
  assert.equal(name, 'write');
  assert.equal(control.path, 'clean.md');
  assert.ok(control.content.length < 100);
  assert.deepEqual(nextCall({ messages: [first, clean] }, 2), ['edit', {
    path: long.path, oldString: long.content.split('\n')[2], newString: wrapped,
  }]);
  assert.equal(nextCall({ messages: [first, clean, edited] }, 3), null);
});

test('a repeated write, stale warning, wrong id or extra result cannot finish the script', () => {
  for (const result of [
    { ...edited, content: success },
    { ...edited, content: `${edited.content}\n${warning}` },
    { ...edited, tool_call_id: 'call_2' },
  ]) assert.throws(() => nextCall({ messages: [first, clean, result] }, 3));
  assert.throws(() => nextCall({ messages: [first, clean, edited, edited] }, 4));
  assert.throws(() => nextCall({ messages: [first, clean] }, 3));
});

test('both initial writes and only the intended final bytes must match', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'markdown-proof-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = name => path.join(dir, name);
  writeFileSync(file('long.md'), long.content);
  writeFileSync(file('clean.md'), '# Heading\n\nA synthetic sentence.\n');
  verifyFiles(file, false);
  assert.throws(() => verifyFiles(file, true));
  writeFileSync(file('long.md'), `# Heading\n\n${wrapped}\n`);
  verifyFiles(file, true);
  assert.throws(() => verifyFiles(file, false));
  writeFileSync(file('clean.md'), '# Heading\n\nA synthetic sentence.');
  assert.throws(() => verifyFiles(file, true));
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
