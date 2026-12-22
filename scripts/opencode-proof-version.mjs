import assert from 'node:assert/strict';

// Keep role trials independent of the versions verified for other host surfaces.
export function roleProofVersion(version) {
  assert.ok(version === '2.6.6' || version === '2.6.7', 'Expected OpenCode 2.6.6 or 2.6.7 for role discovery');
  return version;
}

export function proofVersion(version) {
  assert.ok(version === '2.6.4' || version === '2.6.6', 'Expected OpenCode 2.6.4 or 2.6.6');
  return version;
}
