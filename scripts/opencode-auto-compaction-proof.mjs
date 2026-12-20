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

function verifyTurns({ idle, sessionID, trace, requests, full }, reminders) {
  // Standalone can issue more than one summary request for a single persisted boundary.
  const turns = requests.filter(r => r.kind !== 'title');
  const attempts = turns.length - reminders.length;
  assert.ok(attempts > 0);
  assert.deepEqual(turns.map(r => r.kind), [
    'primary', 'primary', ...Array(attempts).fill('compaction'), ...Array(reminders.length - 2).fill('primary'),
  ]);
  const primary = turns.filter(r => r.kind === 'primary');
  assert.deepEqual(primary.map(({ messages }) => {
    const last = messages.at(-1);
    const parts = Array.isArray(last.content) ? last.content.map(p => p.text) : [last.content];
    return last.role === 'user' && parts.some(text => text?.includes(reason));
  }), reminders);
  const stops = trace.filter(r => r.step === 'run' && r.script === 'hook-stop.mjs');
  assert.deepEqual(stops.map(r => r.status), reminders.map((_, i) => reminders[i + 1] ? 2 : 0));

  const rows = full.trim().split('\n').map(JSON.parse);
  assert.ok(sessionID && idle.every(r => r.sessionID === sessionID && r.version === '2.6.4'));
  const replies = rows.filter(r => r.type === 'assistant').map(r => r.message);
  assert.equal(replies.length, reminders.length);
  assert.deepEqual(idle.map(idleSample), replies.map(({ id }, i) => ({
    id, context: i === 1 ? 63_000 : 10_000,
  })));
  return { rows, primary };
}

export function verifyAutomatic(proof) {
  const { rows, primary } = verifyTurns(proof, [false, true, false, true, false, false]);
  assert.match(JSON.stringify(primary[2].messages), /Loopback probe marker/u);
  assert.deepEqual(rows.map(r => r.subtype ?? r.type), [
    'assistant', 'assistant', 'compact_boundary', ...Array(4).fill('assistant'),
  ]);
  const { boundary } = rows[2];
  assert.ok(typeof boundary === 'string' && boundary.length > 0);
  assert.deepEqual(proof.idle.map(r => r.boundary), [null, null, ...Array(4).fill(boundary)]);
}

export function verifyFailed(proof) {
  const { rows, primary } = verifyTurns(proof, [false, true, false, false]);
  const summaries = proof.requests.filter(r => r.kind === 'compaction');
  assert.ok(summaries.every(r => r.status === 400));
  assert.doesNotMatch(JSON.stringify(primary), /Loopback probe marker/u);
  assert.deepEqual(proof.history.map(r => r.type), ['assistant', 'assistant', 'compaction', 'assistant', 'assistant']);
  assert.equal(proof.history[2].status, 'failed');
  assert.deepEqual(rows.map(r => r.type), Array(4).fill('assistant'));
  assert.ok(proof.idle.every(r => r.boundary === null));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await run({ handoff, primaryTokens, verify: verifyAutomatic });
  console.log('One automatic boundary matched history. The 10k reminder fired once on each side.');
  await run({ handoff, primaryTokens, failCompact: true, verify: verifyFailed });
  console.log('Failed automatic compaction: no completed boundary or repeated 10k reminder with retries disabled.');
}
