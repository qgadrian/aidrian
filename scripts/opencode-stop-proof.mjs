// Opt-in: isolate the Stop route on a private standalone host.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ANNOUNCE_LEAD } from '../plugins/aidrian/lib/stop-announce.mjs';
import { MERGE_HAND_BACK_LEAD } from '../plugins/aidrian/lib/stop-handback.mjs';
import { sampleReminder } from '../plugins/aidrian/lib/session-length.mjs';
import { summary } from './opencode-compaction-proof.mjs';
import { run, stream } from './opencode-proof.mjs';

const announcement = 'Next, OpenCode writes the plan file. Starting now unless the Human says otherwise.';
export const guard = { event: 'Stop', script: 'hook-stop.mjs', fixture: 'stop' };

function contains({ content }, text) {
  if (typeof content === 'string') return content.includes(text);
  return Array.isArray(content) && content.some((part) => part.type === 'text' && part.text.includes(text));
}

export function delivered(messages, expected) {
  const index = messages.findLastIndex((m) => m.role === 'assistant' && contains(m, expected));
  return index >= 0 && messages.slice(index + 1).some((m) => m.role === 'user' && contains(m, ANNOUNCE_LEAD));
}

export function reply({ messages, tools }, response, observations, report = announcement) {
  const main = tools?.length && messages.some((m) => m.role === 'user' && contains(m, 'Run the probe'));
  const content = main && !observations.length ? report : 'done';
  if (main) observations.push(delivered(messages, report));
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

const handoff = { mode: 'ask', maxTokens: 10_000 };
const reason = sampleReminder({ tokens: 10_000, boundary: null }, handoff, null).reason;

export function thresholdReply({ messages }, response, observations, kind) {
  let content = 'done';
  let tokens = 10_000;
  if (kind === 'primary') {
    const last = messages.at(-1);
    if (contains(last, 'Run the probe')) tokens = 9999;
    const repeated = last.role === 'user' && contains(last, reason) && messages.at(-2)?.role === 'assistant';
    observations.push(repeated ? 'reminder' : 'primary');
  }
  if (kind === 'compaction') {
    observations.push('compaction');
    content = summary(messages.at(-1).content);
  }
  stream(response, { role: 'assistant', content }, false, {
    prompt_tokens: tokens, completion_tokens: 3, prompt_tokens_details: { cached_tokens: 1000 },
  });
}

export function verifyThreshold(trace, calls, observations) {
  assert.deepEqual(observations, ['primary', 'primary', 'reminder', 'primary', 'compaction', 'primary', 'reminder']);
  assert.deepEqual(trace.filter(r => r.step === 'run').map(r => r.status), [0, 2, 0, 0, 0, 2, 0]);
  assert.ok(calls.every(c => c.session_id === calls[0].session_id && !Object.hasOwn(c, 'usage_lines')));
  const boundary = calls[5].context_sample.boundary;
  assert.ok(typeof boundary === 'string' && boundary.length > 0);
  assert.deepEqual(calls.map(c => [c.stop_hook_active, c.context_sample]), [
    [false, { tokens: 9999, boundary: null }],
    [false, { tokens: 10_000, boundary: null }], [true, undefined],
    [false, { tokens: 10_000, boundary: null }], [false, undefined],
    [false, { tokens: 10_000, boundary }], [true, undefined],
  ]);
}

function verifyLive(trace, calls, observations) {
  verifyThreshold(trace, calls, observations);
  for (const [index, verdict] of ['control', 'refusal'].entries()) {
    const file = new URL(`../test/fixtures/hosts/opencode/stop-${verdict}.json`, import.meta.url);
    const { pre } = JSON.parse(readFileSync(file, 'utf8'));
    const call = calls[index];
    assert.equal(call.last_assistant_message, 'done');
    assert.deepEqual({ ...call, cwd: '<cwd>', session_id: 'ses_probe', last_assistant_message: '<reply>' }, pre);
  }
}

// The merge hand-back mode (`--handback`): OpenCode keeps no transcript the Stop hook reads, so the check reads the
// `call_actions` row the Bash post-tool hook wrote for the turn's gate call (docs/hooks.md#merge-hand-back-check). The
// scripted model runs a stub gate that prints a path refusal, then reports. A report without the item is sent back once,
// and the control, whose report holds the item, is not. The stub is a fixed file this probe writes; nothing else runs.
const GATE = './aidrian pr auto-merge 7 --check';
const ITEM = '**For ProbeHuman**\n- High: needs ProbeHuman\'s review and merge: #7 touches `AGENTS.md`, which auto-merge never merges.';
const handBack = {
  guard,
  config: { names: { human: 'ProbeHuman', ai: 'ProbeAssistant' } },
  routes: [{ event: 'PostToolUse', script: 'hook-bash-post.mjs' }],
  prepare: (dir) => writeFileSync(path.join(dir, 'aidrian'),
    '#!/bin/sh\necho \'auto-merge off for #7: it changes "AGENTS.md", which instructs AI sessions\'\nexit 1\n', { mode: 0o700 }),
};

export function handBackReply(report) {
  return ({ messages, tools }, response, observations) => {
    const main = tools?.length && messages.some((m) => m.role === 'user' && contains(m, 'Run the probe'));
    if (!main) return stream(response, { role: 'assistant', content: 'done' });
    if (!messages.some((m) => m.role === 'tool')) {
      return stream(response, { role: 'assistant', tool_calls: [{ index: 0, id: 'call_gate', type: 'function',
        function: { name: 'shell', arguments: JSON.stringify({ command: GATE }) } }] }, true);
    }
    const sent = messages.some((m) => m.role === 'user' && contains(m, MERGE_HAND_BACK_LEAD));
    observations.push(sent ? 'sent-back' : 'report');
    stream(response, { role: 'assistant', content: sent ? ITEM : report });
  };
}

function handBackVerify(report, expected) {
  return (trace, calls, observations) => {
    const stops = calls.filter((c) => c.hook_event_name === 'Stop');
    const posts = calls.filter((c) => c.hook_event_name === 'PostToolUse');
    assert.deepEqual(posts.map((c) => c.tool_input?.command), [GATE], 'the gate call reached the Bash post-tool hook');
    assert.equal(posts[0].tool_response?.output?.exitCode, 1);
    assert.deepEqual(trace.filter(({ step }) => step === 'run').map(({ script, status }) => [script, status]),
      expected === 'sent-back'
        ? [['hook-bash-post.mjs', 0], ['hook-stop.mjs', 2], ['hook-stop.mjs', 0]]
        : [['hook-bash-post.mjs', 0], ['hook-stop.mjs', 0]]);
    assert.equal(trace.filter(({ step }) => step === 'send-back').length, expected === 'sent-back' ? 1 : 0);
    if (expected === 'sent-back') {
      assert.deepEqual(observations, ['report', 'sent-back'], 'the merge hand-back reason reached the model once');
      assert.deepEqual(stops.map((c) => [c.stop_hook_active, c.last_assistant_message]), [[false, report], [true, ITEM]]);
      console.log('A path refusal the report left out was sent back once, from the call_actions row.');
    } else {
      assert.deepEqual(observations, ['report']);
      assert.deepEqual(stops.map((c) => [c.stop_hook_active, c.last_assistant_message]), [[false, report]]);
      console.log('The control, whose report held the item, was not sent back.');
    }
    assert.ok(stops.every((c) => c.session_id === stops[0].session_id && !Object.hasOwn(c, 'transcript_path')));
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv.includes('--handback')) {
  const left = 'Done. #7 is ready.';
  await run({ ...handBack, reply: handBackReply(left), verify: handBackVerify(left, 'sent-back') });
  await run({ ...handBack, reply: handBackReply(ITEM), verify: handBackVerify(ITEM, 'control') });
} else if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await run({ guard, reply, verify });
  await run({ guard, reply: thresholdReply, verify: verifyLive, session: { handoff },
    resume: [{ prompt: 'Reach ceiling' }, { prompt: 'Repeat ceiling', compact: true }, { prompt: 'After compaction' }] });
  console.log('The shared token reminder reached the model at the ceiling and after compaction only.');
}
