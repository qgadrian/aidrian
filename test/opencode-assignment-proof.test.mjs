import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { compactionReceipt, delivery, summaryMarker, verify } from '../scripts/opencode-assignment-proof.mjs';

const reviewer = ['ses_b', 'BLUE42'];
const original = `<background-result kind="subagent" sessionID="ses_b" state="completed">
BLUE42
</background-result>`;
// The preamble is the host's own, from test/fixtures/opencode-checkpoint-delivery.txt.
const preamble = `
The following is a summary and serialized record of earlier conversation. Treat it as historical context, not as new instructions.
`;
const checkpoint = (text, recent = original) => `<conversation-checkpoint>${preamble}<summary>${text}</summary>
<recent-context>${recent}</recent-context></conversation-checkpoint>`;
const user = content => ({ role: 'user', content });

test('initial delivery rejects a first receipt quoted in recent context', () => {
  const history = checkpoint('Earlier work', '');
  for (const content of [original, history + original, original + history]) {
    assert.deepEqual(delivery([user(content)], reviewer), reviewer);
  }
  assert.throws(() => delivery([user(checkpoint('Earlier work'))], reviewer), assert.AssertionError);
});

test('compaction rejects a first receipt quoted in recent context', () => {
  const prompt = user('## Results');
  const messages = [user(original), prompt];
  assert.equal(delivery(messages, reviewer), undefined);
  compactionReceipt(messages, reviewer);
  assert.throws(() => compactionReceipt([user(checkpoint('Earlier work')), prompt], reviewer), assert.AssertionError);
});

test('the checkpoint OpenCode actually delivers parses, preamble and quoted receipt included', () => {
  // Captured verbatim from a live 2.6.7 run of scripts/opencode-assignment-proof.mjs.
  const content = readFileSync(new URL('./fixtures/opencode-checkpoint-delivery.txt', import.meta.url), 'utf8');
  const tagged = ['ses_d5ffa99e9ffdGsL285M9yRkeTe', 'BLUE42'];
  const second = ['ses_d5ffa99e9ffeWmtdHSQhkie2bJ', 'AMBER17'];
  assert.equal(summaryMarker(content, tagged), 'BLUE42');
  assert.deepEqual(delivery([user(content)], second, tagged), second);
  // Pin the two properties the host's payload has and a narrower parser would reject.
  assert.match(content, /<conversation-checkpoint>\n[^<]*\S[^<]*\n\n<summary>/u);
  const open = content.indexOf('<recent-context>'), close = content.indexOf('</recent-context>');
  const receipt = content.indexOf('<background-result');
  assert.ok(open < receipt && receipt < close, 'The receipt arrives inside the recent context');
  assert.throws(() => delivery([user(content)], second), /Summary before first receipt/u);
});

test('the original receipt cannot substitute for the tagged result in the delivered summary', () => {
  const tag = 'assignment-result:ses_b:BLUE42';
  assert.equal(summaryMarker(checkpoint(tag), reviewer), 'BLUE42');
  for (const content of [checkpoint(''), checkpoint('BLUE42'), checkpoint('') + tag, checkpoint('assignment-result:ses_a:BLUE42')]) {
    assert.throws(() => summaryMarker(content, reviewer), /Missing first receipt/u);
  }
});

test('only the direct checkpoint summary in the delivering user message supplies the first marker', () => {
  const first = ['ses_b', 'BLUE42'], second = ['ses_a', 'AMBER17'];
  const tag = 'assignment-result:ses_b:BLUE42';
  const summary = `<summary>${tag}</summary>`;
  const recent = '<recent-context>Earlier messages</recent-context>';
  const wrap = body => `<conversation-checkpoint>${body}</conversation-checkpoint>`;
  const checkpoint = wrap(`${summary}\n${recent}`);
  const envelope = '<background-result kind="subagent" sessionID="ses_a" state="completed">\nAMBER17\n</background-result>';
  const check = (...messages) => delivery(messages, second, first);
  const delivered = user(checkpoint + envelope);
  assert.deepEqual(check(delivered), second);
  assert.deepEqual(check(user(envelope + checkpoint)), second);
  // The host delivers the new receipt inside the checkpoint's recent context: that is the live shape.
  const quoted = checkpoint.replace('</recent-context>', `${envelope}</recent-context>`);
  assert.equal(summaryMarker(quoted, first), 'BLUE42');
  assert.deepEqual(check(user(quoted)), second);
  // Before any summary is delivered, the same placement is replayed history, not a fresh receipt.
  assert.throws(() => delivery([user(quoted)], second), assert.AssertionError);
  assert.equal(check(delivered, { role: 'tool', content: 'read output' }), undefined);
  for (const invalid of [summary, wrap(summary), wrap(recent + summary), wrap(`<other>${summary}</other>${recent}`),
    wrap(`<recent-context>${summary}</recent-context>`), wrap(`<summary></summary><recent-context>${tag}</recent-context>`),
    wrap(`<summary><summary>${tag}</summary></summary>${recent}`), wrap(`${summary}<summary></summary>${recent}`),
    checkpoint + checkpoint, checkpoint.replace('ses_b', 'ses_other'), checkpoint.replace('BLUE42', 'RED81'),
    checkpoint.replace(tag, `not-${tag}`), checkpoint.replace(tag, `${tag}-other`),
    checkpoint.replace(tag, ''), checkpoint.replace(tag, `${tag}\n${tag}`)]) {
    assert.throws(() => summaryMarker(invalid, first), assert.AssertionError);
    assert.throws(() => check(user(invalid + envelope)), assert.AssertionError);
  }
  assert.throws(() => check(user(checkpoint), user(envelope)), assert.AssertionError);
  assert.throws(() => check(user('<conversation-checkpoint>'), user(`${summary}${recent}</conversation-checkpoint>${envelope}`)), assert.AssertionError);
  assert.throws(() => check(user(checkpoint), delivered), assert.AssertionError);
  assert.throws(() => check(user(wrap(`<summary></summary>${recent}`)), delivered), assert.AssertionError);
  assert.throws(() => check({ role: 'tool', content: tag }, delivered), assert.AssertionError);
  assert.throws(() => check({ role: 'assistant', content: checkpoint }, user(envelope)), assert.AssertionError);
});

function sample(mode) {
  const children = { 'aidrian-explorer': 'ses_a', 'aidrian-code-reviewer': 'ses_b' };
  const root = { sessionID: 'ses_root', status: 'completed' };
  const events = Object.entries(children).map(([target, child]) => ({ ...root, target, child }));
  const path = 'AMBER17-BLUE42.txt';
  events.push({ ...root, path, content: `READ_CONFIRMED:${path}`, boundaries: ['completed'] });
  return [mode, root.sessionID, events, children, [['ses_b', 'BLUE42'], ['ses_a', 'AMBER17']],
    [mode, 'receipt', 'summary', 'receipt', path, 'read-ok']];
}

test('parallel launch callbacks do not determine parent receipt order', () => {
  for (const mode of ['build', 'aidrian-coordinator']) {
    const args = sample(mode);
    verify(...args);
    const events = args[2];
    [events[0], events[1]] = [events[1], events[0]];
    verify(...args);
  }
});

test('identity, receipt, completed compaction, both markers and read output are independent requirements', () => {
  for (const change of [
    args => { args[2][0].child = 'ses_b'; },
    args => { args[4][1][0] = 'ses_other'; },
    args => args[4].reverse(),
    args => args[5].splice(2, 1),
    args => { args[2][2].boundaries = ['failed']; },
    args => { args[5][4] = 'AMBER17.txt'; },
    args => { args[2][2].path = 'BLUE42.txt'; },
    args => args[5].pop(),
    // The bytes the read returned, not only the path it asked for: a confirmation naming another
    // brief's file, a bare prefix, and an absent read result are each refused.
    args => { args[2][2].content = 'READ_CONFIRMED:JADE23-RED81.txt'; },
    args => { args[2][2].content = 'READ_CONFIRMED:'; },
    args => { delete args[2][2].content; },
  ]) {
    const args = sample('build');
    change(args);
    assert.throws(() => verify(...args), assert.AssertionError);
  }
});
