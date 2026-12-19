// Opt-in: exercise the dormant Stop route on a private standalone host.
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { ANNOUNCE_LEAD } from '../plugins/aidrian/lib/stop-announce.mjs';
import { run, stream } from './opencode-proof.mjs';

const announcement = 'Next, OpenCode writes the plan file. Starting now unless the Human says otherwise.';

function contains({ content }, text) {
  if (typeof content === 'string') return content.includes(text);
  return Array.isArray(content) && content.some((part) => part.type === 'text' && part.text.includes(text));
}

export function delivered(messages, expected) {
  const index = messages.findLastIndex((m) => m.role === 'assistant' && contains(m, expected));
  return index >= 0 && messages.slice(index + 1).some((m) => m.role === 'user' && contains(m, ANNOUNCE_LEAD));
}

export function reply({ messages, tools }, response, observations) {
  const main = tools?.length && messages.some((m) => m.role === 'user' && contains(m, 'Run the probe'));
  const content = main && !observations.length ? announcement : 'done';
  if (main) observations.push(delivered(messages, announcement));
  stream(response, { role: 'assistant', content });
}

function verify(trace, calls, observations) {
  assert.deepEqual(trace.map(({ step, status }) => [step, status]),
    [['setup', 1], ['run', 2], ['send-back', 'stop'], ['run', 0]]);
  assert.deepEqual(observations, [false, true], 'expected the stop reason in the second model request');
  assert.deepEqual(calls.map((c) => [c.stop_hook_active, c.last_assistant_message]), [[false, announcement], [true, 'done']]);
  assert.equal(calls[0].session_id, calls[1].session_id);
  assert.match(calls[0].session_id, /^ses_[a-zA-Z0-9]+$/u);
  console.log('The second model request carried the Stop announcement warning. The next idle ended the turn.');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await run({ reply, verify });
