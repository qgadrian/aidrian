import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { reportHash } from '../plugins/aidrian/lib/dispatch-rows.mjs';
import { resumeGate, verifyCorrelation } from '../scripts/opencode-resume-correlation-proof.mjs';

function fixture() {
  const root = 'ses_root', folder = '/dispatch';
  const ids = { amber: 'ses_one', blue: 'ses_two' };
  const corrections = [], deliveries = [], rows = [];
  for (const turn of ['amber', 'blue', 'again-blue', 'again-amber']) {
    const name = turn.replace('again-', '');
    const session = ids[name];
    corrections.push({ session, turn, text: `The hook will not write it. \`/dispatch/${name}-general.json\`` });
    deliveries.push(`<background-result kind="subagent" sessionID="${session}" state="completed" description="Check marker">
answer-${turn}
</background-result>`);
    const common = { session_id: root, agent_id: session, agent_type: 'general' };
    rows.push({ ...common, event: 'dispatch', resumed: turn !== name,
      prompt_sha256: reportHash(`Check ${turn}.\nHandoff file: /dispatch/${turn}-general.json`) });
    for (const sent_back of [true, false]) rows.push({ ...common, event: 'stop', sent_back,
      sent_back_for: sent_back ? ['handoff'] : [], delivered: 'missing', handoffs_written: 0 });
  }
  return { root, folder, ids, corrections, deliveries, rows, files: Array(9).fill([]) };
}

test('one parent receives both corrected answers in reverse resume order', () => verifyCorrelation(fixture()));

for (const [label, change] of Object.entries({
  'sibling marker': f => { f.corrections[2].text = f.corrections[0].text; },
  'replacement marker': f => { f.corrections[2].text = f.corrections[2].text.replace('blue', 'again-blue'); },
  'sibling correction': f => { f.corrections[2].session = f.ids.amber; },
  'sibling dispatch': f => { f.rows[6].agent_id = f.ids.amber; },
  'foreign root': f => { f.rows[7].session_id = 'ses_other'; },
  'wrong result ID': f => { f.deliveries[2] = f.deliveries[2].replace('ses_two', 'ses_one'); },
  'wrong answer': f => { f.deliveries[2] = f.deliveries[2].replace('again-blue', 'again-amber'); },
  'forward delivery': f => { f.deliveries.splice(2, 2, ...f.deliveries.slice(2).reverse()); },
})) {
  test(`rejects ${label}`, () => {
    const evidence = fixture();
    change(evidence);
    assert.throws(() => verifyCorrelation(evidence), assert.AssertionError);
  });
}

const response = () => Object.assign(new EventEmitter(), { writable: true, destroy() { this.destroyed = true; } });
for (const first of ['amber', 'blue']) {
  test(`both requests must be live before release, ${first} arrives first`, t => {
    const gate = resumeGate();
    t.after(gate.close);
    const released = [];
    for (const name of new Set([first, 'amber', 'blue'])) {
      assert.deepEqual(released, []);
      gate.hold(name, response(), () => released.push(name));
    }
    assert.deepEqual(released, ['blue']);
    gate.delivered();
    assert.deepEqual(released, ['blue', 'amber']);
  });
}

test('early delivery cannot release amber before blue arrives', t => {
  const gate = resumeGate();
  t.after(gate.close);
  const released = [];
  gate.hold('amber', response(), () => released.push('amber'));
  assert.throws(() => gate.delivered(), /blue not released/u);
  assert.deepEqual(released, []);
});

test('a duplicate blue request cannot reopen the gate after blue was released', t => {
  const gate = resumeGate();
  t.after(gate.close);
  const released = [];
  for (const name of ['amber', 'blue']) gate.hold(name, response(), () => released.push(name));
  assert.throws(() => gate.hold('blue', response(), () => released.push('duplicate')), /blue already released/u);
  gate.delivered();
  assert.deepEqual(released, ['blue', 'amber']);
});

test('a disconnected first request cannot count as overlap', t => {
  const gate = resumeGate();
  t.after(gate.close);
  const first = response();
  gate.hold('blue', first, assert.fail);
  first.emit('close');
  assert.throws(() => gate.hold('amber', response(), assert.fail), /disconnected/u);
});
