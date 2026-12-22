import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { verifyOverlap } from '../scripts/opencode-assignment-overlap-proof.mjs';
import { compactionReceipt, delivery, verify, summaryMarker } from '../scripts/opencode-assignment-proof.mjs';

test('importing the embedded runner with its path in argv never starts a listener', () => {
  const path = fileURLToPath(new URL('../scripts/opencode-assignment-overlap-proof.mjs', import.meta.url));
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    import { Server } from 'node:net';
    Server.prototype.listen = () => { throw Error('Unexpected listener'); };
    await import(process.argv[1]);
  `, path], { timeout: 5000 });
});

const receipt = ([id, marker]) => `<background-result kind="subagent" sessionID="${id}" state="completed">
${marker}
</background-result>`;

test('compaction requires the child and marker in one receipt, not loose text', () => {
  const pair = ['ses_b', 'BLUE42'];
  const user = content => ({ role: 'user', content });
  compactionReceipt([{ role: 'system', content: 'Expect <background-result>' },
    { role: 'tool', content: 'Expect <background-result kind="subagent">' },
    user(receipt(pair)), user('Summarize')], pair);
  for (const text of ['BLUE42', 'ses_b BLUE42', receipt(['ses_other', 'BLUE42']),
    receipt(['ses_b', 'RED81']) + ' BLUE42', receipt(pair).replace('completed', 'failed')]) {
    assert.throws(() => compactionReceipt([user(text)], pair), assert.AssertionError);
  }
  assert.throws(() => compactionReceipt(receipt(pair).split('\n').map(user), pair), assert.AssertionError);
  for (const role of ['system', 'assistant', 'tool']) {
    const messages = [{ role, content: receipt(['ses_other', 'RED81']) }, user(receipt(pair))];
    assert.throws(() => compactionReceipt(messages, pair), assert.AssertionError);
    assert.throws(() => delivery(messages, pair), assert.AssertionError);
  }
});

test('reject mixed and duplicate receipts and tags in either order, even across messages', () => {
  const first = ['ses_b', 'BLUE42'], second = ['ses_a', 'AMBER17'];
  const tag = 'assignment-result:ses_b:BLUE42';
  const summary = text => `<summary>${text}</summary>`;
  const check = (...parts) => delivery(parts.map(content => ({ role: 'user', content })), second, first);
  const own = receipt(second);
  assert.deepEqual(check(summary(tag) + own), second);
  for (const extra of [receipt(['ses_foreign', 'JADE23']), own]) {
    for (const pair of [[extra, own], [own, extra]]) {
      assert.throws(() => check(summary(tag), ...pair), assert.AssertionError);
      assert.throws(() => check(summary(tag) + pair.join('\n')), assert.AssertionError);
    }
  }
  for (const extra of ['assignment-result:ses_foreign:RED81', tag]) {
    for (const pair of [[extra, tag], [tag, extra]]) {
      assert.throws(() => check(summary(pair.join('\n')) + own), assert.AssertionError);
      assert.throws(() => check(summary(pair[0]), summary(pair[1]) + own), assert.AssertionError);
    }
  }
});

function sample() {
  const roots = [], events = [], probes = new Map();
  for (const [mode, markers] of [['build', ['AMBER17', 'BLUE42']], ['aidrian-coordinator', ['JADE23', 'RED81']]]) {
    const id = `ses_root${roots.length}`;
    roots.push({ id, mode, correlation: mode });
    const children = { 'aidrian-explorer': `${id}a`, 'aidrian-code-reviewer': `${id}b` };
    const base = { sessionID: id, status: 'completed' };
    for (const [target, child] of Object.entries(children)) events.push({ ...base, target, child });
    const path = `${markers.join('-')}.txt`;
    events.push({ ...base, path, boundaries: ['completed'] });
    probes.set(mode, { check(rows) {
      verify(mode, id, rows, children, [[`${id}b`, markers[1]], [`${id}a`, markers[0]]],
        [mode, 'receipt', 'summary', 'receipt', path, 'read-ok'], markers);
    } });
  }
  return { roots, events, probes };
}

test('one root cannot supply the other root’s overlap, child, compaction, or read', () => {
  for (const change of [
    ({ roots }) => { roots[1].correlation = 'build'; },
    ({ events }) => { events[4].child = events[1].child; },
    ({ events }) => { events[5].boundaries = []; },
    ({ events }) => { events[5].path = events[2].path; },
    ({ events }) => { events[2].sessionID = events[5].sessionID; },
  ]) {
    const result = sample();
    const check = () => verifyOverlap(result, ['aidrian-coordinator', 'build'], result.probes);
    check();
    change(result);
    assert.throws(check, assert.AssertionError);
  }
  assert.throws(() => summaryMarker('<summary>assignment-result:ses_root0b:BLUE42</summary>',
    ['ses_root1b', 'RED81']), assert.AssertionError);
});
