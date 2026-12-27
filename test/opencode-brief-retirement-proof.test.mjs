import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { expectedReason, verifyIdle, verifyRetirement } from '../scripts/opencode-brief-retirement-proof.mjs';

test('importing the live runner with its path in argv starts no host', () => {
  const path = fileURLToPath(new URL('../scripts/opencode-brief-retirement-proof.mjs', import.meta.url));
  // This runs once. The child's temporary folder does not exist, so an entry guard that fired exits non-zero.
  // process-proof: the guard reads its own process's argv, so only another process can put the probe's path there, and one that fired would start the live run inside the test runner.
  const stdout = execFileSync(process.execPath, ['--input-type=module', '-e',
    'await import(process.argv[1]); process.stdout.write("imported");', path],
  { timeout: 10_000, encoding: 'utf8', env: { ...process.env, TMPDIR: '/aidrian-no-such-folder' } });
  assert.equal(stdout, 'imported');
});

const head = 'c'.repeat(40);
const child = 'ses_child';
const markers = ['/tmp/587-initial.json', '/tmp/587-replacement.json'];
const sound = { delivered: [expectedReason(child, markers, 42, head)], child, markers, pr: 42, head,
  files: 0, launches: ['launch', 'resume'], receipts: 2 };

test('the send-back is accepted only when it names both briefs, oldest first, with a fresh child for the replacement', () => {
  verifyRetirement(sound);
  const reason = sound.delivered[0];
  assert.ok(markers.every((marker) => reason.includes(`${child} (${marker})`)));
  for (const delivered of [[], [reason, reason],
    [reason.replace(` and ${child} (${markers[1]})`, '')],
    [reason.replace(`${child} (${markers[0]})`, `${child} (${markers[1]})`).replace(` and ${child} (${markers[1]})`, ` and ${child} (${markers[0]})`)],
    [reason.replace(' A child named above more than once was resumed', ' A child was resumed')],
    [reason.replace('retire the work a newer brief superseded', 'leave the work running')],
    [reason.replace(head, 'd'.repeat(40))], [reason.replace('#42.', '#43.')],
    [`${reason} And one more thing.`]]) {
    assert.throws(() => verifyRetirement({ ...sound, delivered }), assert.AssertionError, JSON.stringify(delivered));
  }
  for (const change of [{ files: 1 }, { receipts: 1 }, { launches: ['launch'] }, { launches: ['launch', 'launch'] },
    { child: 'child' }, { child: 'ses_other' }]) {
    assert.throws(() => verifyRetirement({ ...sound, ...change }), assert.AssertionError, JSON.stringify(change));
  }
});

// The shape OpenCode 2.6.7 gave the live probe: the children's results are `synthetic` messages inside the turn the
// review step is read from, so the idle check holds both that they are there and that the step is still readable.
const assistant = (name, state, id = `msg_${name}`) => ({ id, type: 'assistant', finish: 'tool-calls',
  content: [{ type: 'tool', name, state: { status: 'completed', ...state } }] });
const result = JSON.stringify({ repo: 'o/r', head, pr: 42, status: 'dispatch',
  dispatch: [{ repo: 'o/r', head, pr: 42, agent: 'critic', pass: 'local', brief: 'brief' }] });
const live = () => [{ type: 'user', id: 'msg_user' },
  assistant('subagent', { input: { agent: 'general', prompt: `Handoff file: ${markers[0]}` } }, 'msg_launch'),
  { id: 'msg_woke', type: 'synthetic', text: '<background-result kind="subagent" sessionID="ses_child" state="completed">\nREPLY\n</background-result>' },
  assistant('skill', { input: { id: 'pr-review-loop' } }),
  assistant('shell', { metadata: { status: 'completed', exit: 0, truncated: false },
    input: { command: 'aidrian pr review 42' }, content: [{ type: 'text', text: result }] }),
  { id: 'msg_done', type: 'assistant', finish: 'stop', content: [{ type: 'text', text: 'Review dispatched.' }] }];

test('the idle check holds the woken turn, an empty background list and the review step the route read', () => {
  const row = { sessionID: 'ses_root', background: [], messages: live() };
  assert.equal(verifyIdle([row], { root: 'ses_root', pr: 42, head }), 1);
  for (const change of [{ background: [{ kind: 'shell', shellID: 'busy' }] },
    { sessionID: 'ses_other' },
    // A turn with no synthetic message is some other session's: this probe's clause is the woken root.
    { messages: live().filter((m) => m.type !== 'synthetic') },
    // The review step itself must still be readable from that turn.
    { messages: live().toSpliced(3, 1) },
    { messages: live().toSpliced(3, 0, { type: 'user', id: 'msg_pause' }) }]) {
    assert.throws(() => verifyIdle([{ ...row, ...change }], { root: 'ses_root', pr: 42, head }), assert.AssertionError, JSON.stringify(Object.keys(change)));
  }
  assert.throws(() => verifyIdle([], { root: 'ses_root', pr: 42, head }), assert.AssertionError);
  assert.throws(() => verifyIdle([row], { root: 'ses_root', pr: 43, head }), assert.AssertionError);
});
