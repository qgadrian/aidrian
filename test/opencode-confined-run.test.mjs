import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { groupEnded, profile, verify } from '../scripts/opencode-confined-run.mjs';

test('only an absent fixture group permits cleanup after a successful launch', () => {
  const missing = (pid, signal) => {
    assert.deepEqual([pid, signal], [-42, 0]);
    throw Object.assign(new Error(), { code: 'ESRCH' });
  };
  assert.equal(groupEnded(42, missing), true);
  assert.equal(groupEnded(42, () => true), false);
  assert.equal(groupEnded(42, () => { throw Object.assign(new Error(), { code: 'EPERM' }); }), false);
  for (const pid of [undefined, 0, 1, -42]) assert.equal(groupEnded(pid, missing), false);
});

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
