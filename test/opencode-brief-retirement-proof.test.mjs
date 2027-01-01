import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { childResult, expectedReason, verifyIdle, verifyRetirement } from '../scripts/opencode-brief-retirement-proof.mjs';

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

// The shape OpenCode gave the live probe: the children's results are `synthetic` messages inside the turn the review
// step is read from, so the idle check holds both that they are there and that the step is still readable.
const assistant = (name, state, id = `msg_${name}`) => ({ id, type: 'assistant', finish: 'tool-calls',
  content: [{ type: 'tool', name, state: { status: 'completed', ...state } }] });
const result = JSON.stringify({ repo: 'o/r', head, pr: 42, status: 'dispatch',
  dispatch: [{ repo: 'o/r', head, pr: 42, agent: 'critic', pass: 'local', brief: 'brief' }] });
const launch = assistant('subagent', { input: { agent: 'general', prompt: `Handoff file: ${markers[0]}` } }, 'msg_launch');
// The envelope as OpenCode 2.7.0 wrote it in the live run of 2027-01-01, in the session and the provider shape alike.
const envelope = '<background-result kind="subagent" sessionID="ses_child" state="completed" description="Review fixture architecture">\nREPLY\n</background-result>';
const woke = { id: 'msg_woke', type: 'synthetic', metadata: { source: 'subagent', childID: child, agent: 'general', state: 'completed' },
  text: envelope };
const live = () => [{ type: 'user', id: 'msg_user' }, launch, woke,
  assistant('skill', { input: { id: 'pr-review-loop' } }),
  assistant('shell', { metadata: { status: 'completed', exit: 0, truncated: false },
    input: { command: 'aidrian pr review 42' }, content: [{ type: 'text', text: result }] }),
  { id: 'msg_done', type: 'assistant', finish: 'stop', content: [{ type: 'text', text: 'Review dispatched.' }] }];

// OpenCode 2.7.0's listing, as the live probe recorded it on 2027-01-01: the root also idles after the launch, while
// the child runs, and lists it there with no status field. Once the child's result lands, the listing is empty.
const running = { kind: 'subagent', sessionID: 'ses_root', childSessionID: child, agent: 'general', description: 'Review fixture architecture' };
const early = { sessionID: 'ses_root', background: [running], messages: [{ type: 'user', id: 'msg_user' }, launch,
  { id: 'msg_wait', type: 'assistant', finish: 'stop', content: [{ type: 'text', text: 'Waiting for the children.' }] }] };
const sentBack = (row) => ({ ...row, messages: [...row.messages,
  { id: 'msg_sent', type: 'synthetic', text: `The review workflow requested a reviewer for #42. ${child}` },
  { id: 'msg_end', type: 'assistant', finish: 'stop', content: [{ type: 'text', text: 'done' }] }] });

test('a child result is a completed result of that child, in the session shape and the provider shape alike', () => {
  const text = woke.text;
  assert.equal(childResult(woke, child), true);
  assert.equal(childResult({ role: 'user', content: text }, child), true);
  for (const message of [
    { ...woke, metadata: { ...woke.metadata, childID: 'ses_other' } },
    { ...woke, metadata: { ...woke.metadata, state: 'error' } },
    { ...woke, metadata: undefined },
    { ...woke, text: text.replace(child, 'ses_other') },
    { id: 'msg_sent', type: 'synthetic', text: 'The review workflow requested a reviewer for #42.' },
    { role: 'user', content: text.replace('state="completed"', 'state="error"') },
    { role: 'user', content: text.replace(child, 'ses_other') },
    { role: 'user', content: `Quoted: ${text}` },
    { role: 'assistant', content: text }, null,
    // A message cut off right after the state, before the opening tag closes, or before the closing tag, in each shape.
    ...[text.slice(0, text.indexOf(' description=')), text.slice(0, text.indexOf('\n')), text.slice(0, text.lastIndexOf('\n'))]
      .flatMap((cut) => [{ ...woke, text: cut }, { role: 'user', content: cut }])]) {
    assert.equal(childResult(message, child), false, JSON.stringify(message));
  }
});

test('the idle check holds the woken turn, an empty background list and the review step the route read', () => {
  const row = { sessionID: 'ses_root', background: [], messages: live() };
  assert.deepEqual(verifyIdle([row], { root: 'ses_root', child, pr: 42, head }), { results: 1, opened: 'msg_woke' });
  // 2.7.0's run: an idle with the child still running comes first, and one after the send-back comes last; the check
  // reads the idle in between, the one the Stop route acted on.
  assert.deepEqual(verifyIdle([early, row, sentBack(row)], { root: 'ses_root', child, pr: 42, head }), { results: 1, opened: 'msg_woke' });
  // The launch and the resume, as the live run has them: two results reach the root, the first opening the turn that
  // resumed the child and the second the turn the review step is read from, so the second alone is that turn's boundary.
  const resume = assistant('subagent', { input: { agent: 'general', sessionID: child, prompt: `Handoff file: ${markers[1]}` } }, 'msg_resume');
  const second = { ...woke, id: 'msg_woke2' };
  const both = live().toSpliced(3, 0, resume, second);
  const resumed = { ...early, messages: [...live().slice(0, 3), resume, early.messages.at(-1)] };
  assert.deepEqual(verifyIdle([early, resumed, { ...row, messages: both }, sentBack({ ...row, messages: both })],
    { root: 'ses_root', child, pr: 42, head }), { results: 2, opened: 'msg_woke2' });
  for (const rows of [
    // The child is listed only while it runs: dropped from the early idle, or still listed once its result landed.
    [{ ...early, background: [] }, row],
    [early, { ...row, background: [running] }],
    [early, row, sentBack({ ...row, background: [running] })],
    // With only the send-back's own idle recorded, the idle the route read is missing.
    [sentBack(row)],
    // The entry listed while a result is pending is this child's, by its id: another child's, or one naming none.
    [{ ...early, background: [{ ...running, childSessionID: 'ses_other' }] }, row],
    [{ ...early, background: [(({ childSessionID, ...rest }) => rest)(running)] }, row],
    // Only this child's result ends its wait: another child's, or one naming none, leaves it running at the route's idle.
    [early, { ...row, messages: live().map((m) => (m === woke ? { ...woke, metadata: { ...woke.metadata, childID: 'ses_other' } } : m)) }],
    [early, { ...row, messages: live().map((m) => (m === woke ? { ...woke, metadata: { source: 'subagent', state: 'completed' } } : m)) }],
    // A synthetic message that is no result of the child, between its last result and the review loop, opens the turn
    // the route reads: that turn was not woken by the child.
    [early, { ...row, messages: live().toSpliced(3, 0, { id: 'msg_other', type: 'synthetic', text: 'Another notice.' }) }]]) {
    assert.throws(() => verifyIdle(rows, { root: 'ses_root', child, pr: 42, head }), assert.AssertionError, JSON.stringify(rows.map((r) => r.background.length)));
  }
  for (const change of [{ background: [{ kind: 'shell', shellID: 'busy' }] },
    { sessionID: 'ses_other' },
    // A turn with no synthetic message is some other session's: this probe's clause is the woken root.
    { messages: live().filter((m) => m.type !== 'synthetic') },
    // The review step itself must still be readable from that turn.
    { messages: live().toSpliced(3, 1) },
    { messages: live().toSpliced(3, 0, { type: 'user', id: 'msg_pause' }) }]) {
    assert.throws(() => verifyIdle([{ ...row, ...change }], { root: 'ses_root', child, pr: 42, head }), assert.AssertionError, JSON.stringify(Object.keys(change)));
  }
  assert.throws(() => verifyIdle([], { root: 'ses_root', child, pr: 42, head }), assert.AssertionError);
  assert.throws(() => verifyIdle([row], { root: 'ses_root', child, pr: 43, head }), assert.AssertionError);
});
