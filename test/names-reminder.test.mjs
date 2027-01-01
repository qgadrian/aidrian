import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

import { callHook } from '../plugins/aidrian/lib/hook-io.mjs';
import { handle } from '../plugins/aidrian/scripts/names-reminder.mjs';
import { handle as promptHandle, promptBody } from '../plugins/aidrian/scripts/hook-prompt.mjs';
import { lastReply, lastReplyFile } from '../plugins/aidrian/lib/names.mjs';
import { openTranscript } from '../plugins/aidrian/lib/transcript-lines.mjs';

test('reply boundaries keep the previous-turn fallback independently of Stop boundaries', async () => {
  const file = path.join(cwd, 'reply.jsonl');
  const human = (content, extra = {}) => ({ type: 'user', message: { content }, ...extra });
  const said = text => ({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
  for (const boundary of [
    human('next'), human('summary', { isCompactSummary: true }), human('peer', { origin: { kind: 'agent' } }),
    { type: 'attachment', attachment: { type: 'queued_command' } }, human('[Request interrupted]'),
  ]) {
    const text = [human('old'), said('I finished.'), boundary].map(JSON.stringify).join('\r\n');
    writeFileSync(file, text);
    const reader = openTranscript(file);
    try { assert.equal(lastReplyFile(reader), lastReply(text)); } finally { reader.close(); }
    assert.equal(lastReply(text), 'I finished.');
    const result = await callHook(promptHandle, { cwd, session_id: 'reply-boundary', transcript_path: file },
      { env: { ...process.env, CLAUDECODE: '1' } });
    assert.equal(result.status, 0);
    assert.match(result.stdout, /Names: the last reply said "I"/u);
  }
});

const cwd = mkdtempSync(path.join(tmpdir(), 'aidrian-names-'));
after(() => rmSync(cwd, { recursive: true, force: true }));
mkdirSync(path.join(cwd, '.aidrian'));
writeFileSync(path.join(cwd, '.aidrian/config.json'), JSON.stringify({ version: 1, names: { human: 'the owner' } }));
const payload = { cwd, session_id: 'root', opencode: { version: '2.6.6' }, last_assistant_message: 'I ran it. I told you.' };

test('the root reply alone gives one plain reminder on stdout', () => {
  const script = path.resolve(import.meta.dirname, '../plugins/aidrian/scripts/names-reminder.mjs');
  const result = spawnSync(process.execPath, [script], { input: JSON.stringify(payload), encoding: 'utf8' });
  assert.equal(result.status, 0);
  assert.equal(result.stderr, '');
  assert.equal(result.stdout, 'Names: the last reply said "I", "you". In this reply, call the human "the owner" and yourself "OpenCode"; ' +
    'a word that quotes someone goes in quotes or backticks.\n');
});

test('subagents, missing projects and replies without violations pass silently', async () => {
  for (const fields of [
    { agent_id: 'child' }, { cwd: '/' }, { last_assistant_message: undefined },
    { last_assistant_message: ['I'] }, { last_assistant_message: 'Done. `you`' },
  ]) {
    assert.deepEqual(await callHook(handle, { ...payload, ...fields }), { status: 0, stdout: '', stderr: '' });
  }
});

test('the helper prints what the prompt hook`s body prints for the same payload, with no attempt warning', async () => {
  for (const fields of [{}, { session_id: 'other' }, { last_assistant_message: 'Done.' }, { agent_id: 'child' }, { cwd: '/' }]) {
    const input = { ...payload, ...fields };
    assert.deepEqual(await callHook(handle, input), await callHook(promptBody, input), JSON.stringify(fields));
  }
  // A payload with no folder runs nothing, where the prompt hook would read the process's own folder.
  assert.deepEqual(await callHook(handle, { ...payload, cwd: undefined }), { status: 0, stdout: '', stderr: '' });
});
