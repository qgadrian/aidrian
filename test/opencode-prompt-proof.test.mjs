import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { replyWords } from '../plugins/aidrian/lib/names.mjs';
import { reminder, verify } from '../scripts/opencode-prompt-proof.mjs';
import { promptFields } from '../plugins/aidrian/opencode/session-hooks.mjs';

test('only the latest completed root reply supplies prompt context', async () => {
  const done = { type: 'assistant', finish: 'stop', content: [{ type: 'text', text: 'Done' }] };
  const event = { prompt: { text: 'next' } };
  const fields = (tail, agent) => promptFields(event, { context: { session: { context: () => [done, tail] } } },
    { root: 'ses_root', agent });
  assert.deepEqual(await fields({ type: 'idle' }), { prompt: 'next', last_assistant_message: 'Done' });
  assert.deepEqual(await fields(done, 'ses_child'), { prompt: 'next' });
  for (const tail of [{ type: 'user' }, { type: 'compaction' }, { ...done, finish: 'error' },
    { ...done, content: [{ type: 'text', text: 'x'.repeat(32769) }] }]) {
    assert.deepEqual(await fields(tail), { prompt: 'next' });
  }
});

test('importing the live probe leaves the unvalidated temporary directory untouched', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'prompt-import-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const probe = new URL('../scripts/opencode-prompt-proof.mjs', import.meta.url);
  execFileSync(process.execPath, ['--input-type=module', '--eval', `
    import { readdirSync } from 'node:fs';
    import assert from 'node:assert/strict';
    const dir = process.env.TMPDIR;
    await import(${JSON.stringify(probe.href)});
    assert.deepEqual(readdirSync(dir), []);
  `], { env: { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, TEMP: dir, TMP: dir } });
});

function evidence() {
  const prompts = ['Run the prompt probe', 'Finish the prompt probe'];
  const trace = prompts.flatMap(() => [{ step: 'setup', status: 1 }, { step: 'run', script: 'hook-prompt.mjs', status: 0 }]);
  const calls = prompts.map(prompt => ({ hook_event_name: 'UserPromptSubmit', opencode: { version: '2.6.4' },
    cwd: '/probe', session_id: 'ses_probe', prompt }));
  const first = { role: 'user', content: prompts[0] };
  const reply = { role: 'assistant', content: 'I finished the first step.' };
  calls[1].last_assistant_message = reply.content;
  const text = `${prompts[1]}\n\nAttached file: aidrian\nDescription: aidrian hook context\n\n${reminder}`;
  const last = { role: 'user', content: [{ type: 'text', text }] };
  return { trace, calls, output: `${reminder}\n`, turns: [[first], [first, reply, last]] };
}

function check({ trace, calls, output, turns }) {
  verify('/probe', trace, calls, output, turns);
}

// The unrouted run, as the bridge runs it now: the advisory prompt helper on both prompts, the first with no reply.
function helperEvidence() {
  const { turns } = evidence();
  const start = { step: 'run', script: 'hook-session-start.mjs', status: 0 };
  const helper = { step: 'run', script: 'names-reminder.mjs', status: 0 };
  const trace = [{ step: 'setup', status: 3 }, start, helper, { step: 'run', script: 'hook-stop.mjs', status: 0 },
    start, helper, { step: 'run', script: 'hook-stop.mjs', status: 0 }];
  const base = { cwd: '/probe', session_id: 'ses_probe', opencode: { version: '2.7.0' } };
  const calls = [{ ...base }, { ...base, last_assistant_message: 'I finished the first step.' }];
  return { trace, calls, output: `${reminder}\n`, turns };
}

test('unrouted, the helper runs on both prompts, with no reply field on the first', () => {
  const check = ({ trace, calls, output, turns }) => verify('/probe', trace, calls, output, turns, false);
  check(helperEvidence());
  for (const change of [
    // The expectation before the helper ran on a prompt with no reply before it: one run, one payload.
    e => { e.trace.splice(2, 1); e.calls.shift(); },
    e => e.trace.splice(2, 1),
    e => e.calls.shift(),
    e => { e.calls[0].last_assistant_message = 'Done.'; },
    e => { delete e.calls[1].last_assistant_message; },
    e => { e.calls[0].prompt = 'Run the prompt probe'; },
    e => e.trace.push({ step: 'run', script: 'hook-prompt.mjs', status: 0 }),
  ]) {
    const sample = helperEvidence();
    change(sample);
    assert.throws(() => check(sample), assert.AssertionError);
  }
});

test('the first reply contains a word that would trigger the names reminder', () => {
  const sample = evidence();
  assert.deepEqual(replyWords(sample.turns[1][1].content), ['I']);
  check(sample);
});

test('proof requires two successful hook runs and one reminder without a transcript', () => {
  for (const change of [
    e => e.trace.pop(),
    e => { e.trace[3].status = 2; },
    e => { e.calls[1].session_id = 'ses_other'; },
    e => { e.calls[1].transcript_path = '/probe/transcript'; },
    e => { delete e.calls[1].last_assistant_message; },
    e => { e.output = 'unexpected'; },
  ]) {
    const sample = evidence();
    change(sample);
    assert.throws(() => check(sample), assert.AssertionError);
  }
});

test('model evidence requires the prior reply, unchanged prompts and no system reminder', () => {
  for (const change of [
    messages => messages.splice(1, 1),
    messages => messages[2].content.push({ type: 'text', text: 'extra' }),
    messages => messages.unshift({ role: 'system', content: 'Names: the last reply said "I".' }),
  ]) {
    const sample = evidence();
    change(sample.turns[1]);
    assert.throws(() => check(sample), assert.AssertionError);
  }
});
