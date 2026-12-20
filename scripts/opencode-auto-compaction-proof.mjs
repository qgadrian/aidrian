// Opt-in: the reminder reply reports enough usage to trigger OpenCode's own compaction.
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { sampleReminder } from '../plugins/aidrian/lib/session-length.mjs';
import { idleSample, run } from './opencode-compaction-proof.mjs';

const handoff = { mode: 'ask', maxTokens: 10_000 };
const reason = sampleReminder({ tokens: handoff.maxTokens, boundary: null }, handoff, null).reason;

function primaryTokens(requests) {
  const count = requests.filter(r => r.kind === 'primary').length;
  return count === 1 ? 63_000 : handoff.maxTokens;
}

export function verifyAutomatic({ idle, sessionID, trace, requests, full }) {
  // Standalone can issue more than one summary request for a single persisted boundary.
  const turns = requests.filter(r => r.kind !== 'title');
  const attempts = turns.length - 6;
  assert.ok(attempts > 0);
  assert.deepEqual(turns.map(r => r.kind), [
    'primary', 'primary', ...Array(attempts).fill('compaction'), ...Array(4).fill('primary'),
  ]);
  const primary = turns.filter(r => r.kind === 'primary');
  assert.match(JSON.stringify(primary[2].messages), /Loopback probe marker/u);
  assert.deepEqual(primary.map(({ messages }) => {
    const last = messages.at(-1);
    const parts = Array.isArray(last.content) ? last.content.map(p => p.text) : [last.content];
    return last.role === 'user' && parts.some(text => text?.includes(reason));
  }), [false, true, false, true, false, false]);
  const stops = trace.filter(r => r.step === 'run' && r.script === 'hook-stop.mjs');
  assert.deepEqual(stops.map(r => r.status), [2, 0, 2, 0, 0, 0]);

  const rows = full.trim().split('\n').map(JSON.parse);
  assert.deepEqual(rows.map(r => r.subtype ?? r.type), [
    'assistant', 'assistant', 'compact_boundary', ...Array(4).fill('assistant'),
  ]);
  const { boundary } = rows[2];
  assert.ok(typeof boundary === 'string' && boundary.length > 0);
  assert.ok(sessionID && idle.every(r => r.sessionID === sessionID && r.version === '2.6.4'));
  assert.deepEqual(idle.map(r => r.boundary), [null, null, ...Array(4).fill(boundary)]);
  const replies = rows.filter(r => r.type === 'assistant').map(r => r.message);
  assert.deepEqual(idle.map(idleSample), replies.map(({ id }, i) => ({
    id, context: i === 1 ? 63_000 : 10_000,
  })));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await run({ handoff, primaryTokens, verify: verifyAutomatic });
  console.log('One automatic boundary matched history. The 10k reminder fired once on each side.');
}
