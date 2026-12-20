import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { verify } from '../scripts/opencode-file-compatibility-proof.mjs';

const names = ['cafe\u0301.txt'];
const before = 'spring\r\nsummer\nfall\r\nwinter\n';
const after = 'spring\r\nsummer\nautumn\r\nwinter\n';
const replies = ['written', before, before, 'edited'];

test('native reads agree with filesystem Unicode lookup', () => {
  verify(before, after, replies, true, names);
  const missing = replies.with(2, 'File not found');
  verify(before, after, missing, false, names);
  assert.throws(() => verify(before, after, missing, true, names));
  assert.throws(() => verify(before, after, replies, false, names));
  assert.throws(() => verify(before, after, replies, true, ['caf\u00e9.txt']));
});

test('write and edit independently preserve mixed line endings', () => {
  assert.throws(() => verify(before.replaceAll('\r', ''), after, replies, true, names));
  assert.throws(() => verify(before, after.replaceAll('\r', ''), replies, true, names));
  assert.throws(() => verify(before, before, replies, true, names));
});
