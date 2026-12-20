import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { verify } from '../scripts/opencode-file-compatibility-proof.mjs';

const names = ['cafe\u0301.txt'];
const before = 'spring\r\nsummer\nfall\r\nwinter\n';
const after = 'spring\r\nsummer\nautumn\r\nwinter\n';
const replies = ['written', before, before, 'edited'];

test('native reads distinguish host fallback from filesystem aliases', () => {
  assert.deepEqual(verify(before, after, replies, true, names), { alias: true, read: true, fallback: null });
  const missing = replies.with(2, 'File not found');
  assert.deepEqual(verify(before, after, missing, false, names), { alias: false, read: false, fallback: false });
  assert.throws(() => verify(before, after, missing, true, names));
  assert.deepEqual(verify(before, after, replies, false, names), { alias: false, read: true, fallback: true });
  assert.throws(() => verify(before, after, replies.with(2, 'Permission denied'), false, names));
  assert.throws(() => verify(before, after, replies, true, ['caf\u00e9.txt']));
});

test('write and edit independently preserve mixed line endings', () => {
  assert.throws(() => verify(before.replaceAll('\r', ''), after, replies, true, names));
  assert.throws(() => verify(before, after.replaceAll('\r', ''), replies, true, names));
  assert.throws(() => verify(before, before, replies, true, names));
});
