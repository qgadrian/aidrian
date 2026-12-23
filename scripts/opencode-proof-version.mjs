import assert from 'node:assert/strict';

export function proofVersion(version) {
  assert.ok(typeof version === 'string' && /^2\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u.test(version),
    'Expected an OpenCode 2.x.y release');
  return version;
}

export function cliVersion(line) {
  const prefix = 'opencode v';
  assert.ok(typeof line === 'string' && line.startsWith(prefix), 'Expected opencode --version output');
  return proofVersion(line.slice(prefix.length));
}
