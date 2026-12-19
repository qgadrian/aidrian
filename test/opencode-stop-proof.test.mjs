import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { ANNOUNCE_LEAD } from '../plugins/aidrian/lib/stop-announce.mjs';
import { delivered, reply } from '../scripts/opencode-stop-proof.mjs';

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
