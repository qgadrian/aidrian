import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { verify } from '../scripts/opencode-live-history-proof.mjs';

const kinds = ['primary', 'compaction', 'primary'];
const boundary = { type: 'compaction', status: 'completed', id: 'summary' };
const first = { version: '2.6.4', sessionID: 'ses_probe', id: 'ses_probe', data: [boundary] };
const assistant = { type: 'assistant', id: 'reply', model: { providerID: 'localprobe', id: 'probe' },
  tokens: { input: 17, output: 5, cache: { read: 0, write: 0 } } };
const last = { ...first, data: [boundary, { type: 'synthetic', id: 'next' }, assistant] };

test('equal idle snapshots demonstrate lost usage only with two confirmed calls in the same session', async () => {
  const rows = [first, first, last, last];
  await verify(rows, kinds);
  await assert.rejects(verify(rows, kinds.slice(1)));
  await assert.rejects(verify(rows.with(1, last), kinds));
  for (const change of [{ id: 'ses_other', sessionID: 'ses_other' }, { data: [assistant, ...last.data] },
    { data: last.data.with(0, { ...boundary, id: 'different' }) }, { data: last.data.with(2, { ...assistant, tokens: undefined }) }]) {
    const changed = { ...last, ...change };
    await assert.rejects(verify([first, first, changed, changed], kinds));
  }
});
