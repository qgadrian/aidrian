import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { compactionReceipt, delivery, summaryMarker, verify } from '../scripts/opencode-assignment-proof.mjs';

const reviewer = ['ses_b', 'BLUE42'];
const original = `<background-result kind="subagent" sessionID="ses_b" state="completed">
BLUE42
</background-result>`;
const checkpoint = (text, recent = original) => `<conversation-checkpoint><summary>${text}</summary>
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
  const quoted = checkpoint.replace('</recent-context>', `${envelope}</recent-context>`);
  assert.equal(summaryMarker(quoted, first), 'BLUE42');
  assert.throws(() => check(user(quoted)), assert.AssertionError);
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
  events.push({ ...root, path, boundaries: ['completed'] });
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
  ]) {
    const args = sample('build');
    change(args);
    assert.throws(() => verify(...args), assert.AssertionError);
  }
});
