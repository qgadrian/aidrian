import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { replyWords } from '../plugins/aidrian/lib/names.mjs';
import { verify } from '../scripts/opencode-prompt-proof.mjs';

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
  const last = { role: 'user', content: [{ type: 'text', text: prompts[1] }] };
  return { trace, calls, output: '', turns: [[first], [first, reply, last]] };
}

function check({ trace, calls, output, turns }) {
  verify('/probe', trace, calls, output, turns);
}

test('the first reply contains a word that would trigger the names reminder', () => {
  const sample = evidence();
  assert.deepEqual(replyWords(sample.turns[1][1].content), ['I']);
  check(sample);
});

test('proof requires two successful hook runs in one session without transcripts or output', () => {
  for (const change of [
    e => e.trace.pop(),
    e => { e.trace[3].status = 2; },
    e => { e.calls[1].session_id = 'ses_other'; },
    e => { e.calls[1].transcript_path = '/probe/transcript'; },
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
