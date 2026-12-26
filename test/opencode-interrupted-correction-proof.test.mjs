import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { originalMarker, receipt, validCorrections, verify, watchClose } from '../scripts/opencode-interrupted-correction-proof.mjs';

const root = 'ses_root', child = 'ses_child';
function sample() {
  return {
    root, child, launches: [[root, child, false, false], [root, child, true, true]],
    pending: [child, 'session.execution.started'], closedAfterIntent: true,
    interrupted: true, events: [child], turns: [['msg_first'], ['msg_first', 'msg_next']],
    traffic: [[child, 'initial'], [child, 'original marker'], [root, 'cancelled', child],
      [root, 'resume'], [child, 'replacement'], [child, 'original marker'], [root, 'fresh', child]],
    files: 0,
  };
}

test('requires affirmative interruption, same-child resume, completed compaction and a new user turn', () => {
  verify(sample());
  for (const change of [
    { interrupted: false }, { events: [] }, { events: [root] }, { child: root }, { files: 1 },
    { closedAfterIntent: false }, { pending: [root, 'session.execution.started'] },
    { pending: [child, 'session.execution.succeeded'] }, { pending: [child, 'session.execution.failed'] },
    { turns: [['msg_first'], ['msg_first', 'msg_first']] },
    { turns: [['msg_first'], ['msg_other', 'msg_next']] },
  ]) assert.throws(() => verify({ ...sample(), ...change }));
  for (const key of Object.keys(sample())) {
    const data = sample();
    delete data[key];
    assert.throws(() => verify(data));
  }
  for (const index of [0, 1, 2, 3]) {
    const data = sample();
    data.launches[1][index] = index < 2 ? 'ses_wrong' : false;
    assert.throws(() => verify(data));
  }
});

test('a later interrupt intent cannot repair an early response close', () => {
  const intent = join(mkdtempSync(join(tmpdir(), 'close-')), 'intent');
  const early = new EventEmitter(), pending = new EventEmitter();
  const disconnected = watchClose(early, intent);
  const held = watchClose(pending, intent);
  early.emit('close');
  writeFileSync(intent, '');
  assert.equal(disconnected(), false);
  assert.equal(held(), undefined);
  pending.emit('close');
  assert.equal(held(), true);
});

test('rejects missing, duplicate, misrouted and stale deliveries or corrections', () => {
  for (const [i, row] of sample().traffic.entries()) {
    for (const replacements of [[], [row, row], [['ses_other', ...row.slice(1)]], [[row[0], 'wrong marker']]]) {
      const data = sample();
      data.traffic.splice(i, 1, ...replacements);
      assert.throws(() => verify(data));
    }
  }
  const data = sample();
  data.traffic[2] = data.traffic.at(-1);
  assert.throws(() => verify(data));
});

test('a replaced or additional architect marker cannot own the correction', () => {
  const reason = 'The hook will not write it. `/fixture/initial-architect.json`';
  const replacement = reason.replace('initial', 'replacement');
  assert.ok(originalMarker(reason, '/fixture'));
  // One correction sentence naming the original marker and a second architect file beside it. The rows below are each
  // caught by the repeated correction or the absent original, so the marker count was asserted and held by no case: it
  // is the clause that says a resume adds no handoff file to the child, which is what makes replacement work need a
  // fresh child (#587 criterion 9), so it needs a row that reaches it.
  const both = `${reason} and \`/fixture/replacement-architect.json\``;
  assert.equal(both.split('The hook will not write it.').length, 2, 'the row reaches the marker count');
  for (const text of [both, replacement, reason + replacement, reason + reason, reason.replace('fixture', 'other')]) {
    assert.ok(!originalMarker(text, '/fixture'), text);
  }
});

test('raw provider history permits replay but not bundled new corrections on either turn', () => {
  const reason = 'The hook will not write it. `/fixture/initial-architect.json`';
  const user = content => ({ role: 'user', content });
  const original = user(reason);
  const replacement = user([{ type: 'text', text: reason.replace('initial', 'replacement') }]);
  const request = (...messages) => ({ kind: 'primary', correlation: child, messages });
  const initial = [user('Initial'), { role: 'assistant', content: 'DRAFT-0' }];
  const first = request(...initial, original);
  const resume = request(...first.messages, user('Replacement'));
  const history = [first, { ...request(user('RESUME')), correlation: root }, resume];
  const next = [...resume.messages, { role: 'assistant', content: 'DRAFT-1' }];
  assert.ok(validCorrections([first], '/fixture'));
  assert.ok(validCorrections(history, '/fixture'));
  assert.ok(validCorrections([...history, request(...next, original)], '/fixture'));
  // Same correction text and total count, but both now follow the second draft.
  const shifted = request(...initial, user('Replacement'), next.at(-1), original, original);
  assert.ok(!validCorrections([...history, shifted], '/fixture'));
  for (const extra of [original, replacement]) {
    assert.ok(!validCorrections([request(...initial, extra, original)], '/fixture'));
    assert.ok(!validCorrections([...history, request(...next, extra, original)], '/fixture'));
    assert.ok(!validCorrections([first, request(...first.messages, extra, user('Replacement'))], '/fixture'));
  }
  assert.ok(!validCorrections([...history, request(...next, replacement)], '/fixture'));
});

test('receipt binds state, exact fresh body and child to one result', () => {
  const result = (state, body) => `<background-result kind="subagent" sessionID="${child}" state="${state}" description="Review fixture architecture">
${body}
</background-result>`;
  const fresh = result('completed', 'FRESH');
  const cancelled = result('cancelled', 'Cancelled');
  assert.equal(receipt(fresh, child), 'fresh');
  assert.equal(receipt(cancelled, child), 'cancelled');
  assert.equal(receipt(fresh, root), 'unexpected');
  for (const text of [fresh + fresh, cancelled + fresh, cancelled + cancelled,
    result('completed', 'DRAFT-1'), result('cancelled', 'DRAFT-0'), result('running', 'FRESH')]) {
    assert.equal(receipt(text, child), 'unexpected');
  }
});
