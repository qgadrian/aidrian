import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { ANNOUNCE_LEAD } from '../plugins/aidrian/lib/stop-announce.mjs';
import { sampleReminder } from '../plugins/aidrian/lib/session-length.mjs';
import { delivered, reply, thresholdReply, verifyThreshold } from '../scripts/opencode-stop-proof.mjs';

test('a tool-free request containing the prompt cannot consume the announcement', () => {
  const messages = [{ role: 'user', content: 'Run the probe' }];
  const observations = [];
  const chunks = [];
  const response = { writeHead() {}, write(data) { chunks.push(data); }, end() {} };
  reply({ messages }, response, observations);
  assert.deepEqual(observations, []);
  reply({ messages, tools: [{}] }, response, observations);
  assert.deepEqual(observations, [false]);
  assert.match(chunks[2], /Starting now/u);
});

test('only a new user message after the announcement proves delivery to the model', () => {
  const prompt = { role: 'user', content: 'Run the probe' };
  const answer = { role: 'assistant', content: 'announcement' };
  const reason = { role: 'user', content: [{ type: 'text', text: ANNOUNCE_LEAD }] };
  assert.equal(delivered([prompt, answer, reason], answer.content), true);
  assert.equal(delivered([prompt, answer], answer.content), false);
  assert.equal(delivered([reason, answer, prompt], answer.content), false);
  assert.equal(delivered([prompt, answer, { ...reason, role: 'system' }], answer.content), false);
  assert.equal(delivered([prompt, reason], answer.content), false);
});

test('only the full threshold reason in a fresh user message counts as delivery', () => {
  const reason = sampleReminder({ tokens: 10_000, boundary: null }, { mode: 'ask', maxTokens: 10_000 }, null).reason;
  assert.match(reason, /10k tokens of context.*20k tokens.*hand off now/);
  assert.doesNotMatch(reason, /each call costs/);
  const answer = { role: 'assistant', content: 'done' };
  const reminder = { role: 'user', content: reason };
  const response = { writeHead() {}, write() {}, end() {} };
  const observed = [];
  for (const messages of [[answer, reminder], [answer, reminder, answer, { role: 'user', content: 'Repeat ceiling' }],
    [answer, { ...reminder, role: 'system' }], [answer, { ...reminder, content: reason.slice(0, 40) }], [reminder]]) {
    thresholdReply({ messages }, response, observed, 'primary');
  }
  assert.deepEqual(observed, ['reminder', 'primary', 'primary', 'primary', 'primary']);
});

test('threshold proof requires suppression, no history and a new completed boundary', () => {
  const trace = [0, 2, 0, 0, 0, 2, 0].map(status => ({ step: 'run', status }));
  const calls = [9999, 10000, null, 10000, null, 10000, null].map((tokens, i) => ({
    session_id: 'ses_probe', stop_hook_active: i === 2 || i === 6,
    context_sample: tokens ? { tokens, boundary: i === 5 ? 'summary' : null } : undefined,
  }));
  const observed = ['primary', 'primary', 'reminder', 'primary', 'compaction', 'primary', 'reminder'];
  verifyThreshold(trace, calls, observed);
  assert.throws(() => verifyThreshold(trace.with(3, { step: 'run', status: 2 }), calls, observed));
  assert.throws(() => verifyThreshold(trace, calls, observed.with(6, 'primary')));
  for (const change of [{ session_id: 'other' }, { usage_lines: 'history' }, { context_sample: { tokens: 10000, boundary: null } }]) {
    assert.throws(() => verifyThreshold(trace, calls.with(5, { ...calls[5], ...change }), observed));
  }
});
