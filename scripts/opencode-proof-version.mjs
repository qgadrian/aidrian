import assert from 'node:assert/strict';

export function proofVersion(version) {
  assert.ok(version === '2.6.4' || version === '2.6.6', 'Expected OpenCode 2.6.4 or 2.6.6');
  return version;
}
