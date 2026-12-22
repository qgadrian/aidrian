import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { verifyIdentity } from '../scripts/opencode-identity-proof.mjs';
import { cliVersion, proofVersion } from '../scripts/opencode-proof-version.mjs';

test('CLI evidence requires one complete OpenCode release line', () => {
  assert.equal(cliVersion('opencode v2.12.34'), '2.12.34');
  for (const line of [undefined, '2.1.0', 'opencode v3.0.0', 'opencode v2.1.0\nopencode v2.1.1', 'opencode v2.1.0+build']) {
    assert.throws(() => cliVersion(line), assert.AssertionError);
  }
});

const root = 'ses_root';
const child = 'ses_child';
const caller = { version: '2.6.4', sessionID: root, id: root, agent: 'build' };
const events = [
  { ...caller, tool: 'shell', command: 'printf %s "$OPENCODE_SESSION_ID" > root.id' },
  { ...caller, tool: 'subagent', target: 'general' },
  { version: '2.6.4', sessionID: child, id: child, parentID: root, agent: 'general', tool: 'shell',
    command: 'printf %s "$OPENCODE_SESSION_ID" > child.id' },
];

test('only the sanitized identity relationships from the standalone run survive', () => {
  const recorded = JSON.parse(readFileSync(new URL('./fixtures/opencode-identity.json', import.meta.url), 'utf8'));
  assert.deepEqual(verifyIdentity(events.map((row) => ({ ...row, directory: '/private/example' })), root, child), recorded);
});

test('identity preserves one exact supported host version throughout the run', () => {
  const rows = events.map(row => ({ ...row, version: '2.6.6' }));
  assert.deepEqual(verifyIdentity(rows, root, child).map(row => row.version), rows.map(row => row.version));
  assert.throws(() => verifyIdentity([events[0], ...rows.slice(1)], root, child));
  for (const version of ['2.0.0', '2.6.5', '2.123.456']) assert.equal(proofVersion(version), version);
  for (const version of ['1.9.9', '3.0.0', '2.01.0', '2.0.00', '2.0', 'v2.0.0', '2.6.6-beta', '2.6.4\n', undefined, ['2.6.6']]) {
    assert.throws(() => proofVersion(version), assert.AssertionError);
  }
});

test('a missing dispatch, swapped shells or inconsistent claims fail without exposing ids', () => {
  const fails = (rows, first = root, second = child) => assert.throws(() => verifyIdentity(rows, first, second),
    (error) => !error.message.includes('ses_'));
  fails([events[0], events[2]]);
  fails(events, child, root);
  fails(events, root, root);
  fails(events, root, '');
  for (const [index, change] of [
    [0, { parentID: child }], [1, { target: 'explore' }], [1, { agent: 'general' }],
    [2, { parentID: undefined }], [2, { parentID: child }], [2, { agent: 'build' }],
    [2, { sessionID: root }], [2, { id: root }], [2, { command: events[0].command }],
  ]) fails(events.map((row, i) => i === index ? { ...row, ...change } : row));
});
