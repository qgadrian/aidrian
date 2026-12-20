import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { sampleReminder } from '../plugins/aidrian/lib/session-length.mjs';
import { verifyAutomatic } from '../scripts/opencode-auto-compaction-proof.mjs';

function evidence() {
  const sessionID = 'ses_probe';
  const handoff = { mode: 'ask', maxTokens: 10_000 };
  const { reason } = sampleReminder({ tokens: 10_000, boundary: null }, handoff, null);
  const requests = ['start', reason, 'Loopback probe marker', reason, 'repeat', 'repeat'].map(content => ({
    kind: 'primary', messages: [{ role: 'user', content }],
  }));
  requests.splice(2, 0, { kind: 'compaction' });
  const trace = [2, 0, 2, 0, 0, 0].map(status => ({ step: 'run', script: 'hook-stop.mjs', status }));
  const idle = trace.map((_, i) => ({
    id: `reply${i}`, type: 'assistant', finish: 'stop', sessionID, version: '2.6.4',
    boundary: i < 2 ? null : 'mark', tokens: { input: i === 1 ? 62_988 : 9988, cache: { read: 12, write: 0 } },
  }));
  const rows = idle.map(({ id }) => ({ type: 'assistant', message: { id } }));
  rows.splice(2, 0, { type: 'system', subtype: 'compact_boundary', boundary: 'mark' });
  return { idle, sessionID, trace, requests, full: rows.map(r => JSON.stringify(r)).join('\n') };
}

test('one completed boundary can follow multiple summary requests and must persist across restarts', () => {
  const proof = evidence();
  verifyAutomatic(proof);
  proof.requests.splice(2, 0, { kind: 'compaction' });
  verifyAutomatic(proof);
  for (const [i, change] of [[1, { boundary: 'mark' }], [2, { boundary: null }], [5, { boundary: 'other' }],
    [3, { sessionID: 'other' }], [4, { id: 'other' }], [1, { tokens: proof.idle[0].tokens }]]) {
    const idle = proof.idle.with(i, { ...proof.idle[i], ...change });
    assert.throws(() => verifyAutomatic({ ...proof, idle }));
  }
  assert.throws(() => verifyAutomatic({ ...proof, full: proof.full.replace('mark', 'other') }));
});

test('requires summary delivery and one Stop reminder per side in both trace and model input', () => {
  for (const [index, replacement] of [[1, 0], [3, 0], [4, 0], [5, 1], [6, 1]]) {
    const proof = evidence();
    proof.requests[index] = proof.requests[replacement];
    assert.throws(() => verifyAutomatic(proof));
  }
  const proof = evidence();
  proof.trace[2].status = 0;
  assert.throws(() => verifyAutomatic(proof));
});
