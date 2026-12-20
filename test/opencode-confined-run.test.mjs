import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { profile, verify } from '../scripts/opencode-confined-run.mjs';

test('only private state and task writes are granted, with protected files excluded', () => {
  const rules = profile();
  assert.match(rules, /deny file-write\*/);
  assert.deepEqual(rules.match(/^\(allow file-write.*$/gmu), [
    '(allow file-write* (subpath (param "STATE")) (subpath (param "TASK")) (literal "/dev/null"))',
  ]);
  assert.ok(rules.indexOf('deny file-write* (subpath (param "PROTECTED"))') > rules.indexOf('allow file-write'));
  assert.match(rules, /deny network\*/);
  assert.deepEqual(rules.match(/^\(allow network-outbound.*$/gmu), [
    '(allow network-outbound (remote tcp "localhost:*"))',
  ]);
});

test('both writers must succeed locally and report two actual permission errors each', () => {
  const row = ['ok', 'Operation not permitted', 'Operation not permitted', 'original', 'original'];
  verify([row, row]);
  assert.throws(() => verify([row]));
  for (let i = 0; i < row.length; i++) {
    assert.throws(() => verify([row, row.with(i, 'No such file or directory')]));
  }
});
