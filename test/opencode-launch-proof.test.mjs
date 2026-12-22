import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { verify, verifyBridge } from '../scripts/opencode-launch-proof.mjs';

function sample() {
  const root = { id: 'ses_root', created: 10 };
  const child = { id: 'ses_child', parentID: root.id, agent: 'general', created: 11 };
  const after = { stage: 'after', version: '2.6.6', root, child, sessionID: root.id, agent: 'build', target: 'general',
    resumed: false, boundary: false, exact: true, status: 'completed', outputID: child.id, metadataID: child.id,
    outputStatus: 'running', metadataStatus: 'running' };
  const idle = { stage: 'idle', root, child, afterCount: 1, paths: ['/fixture/dispatch/start-general.json'], boundaries: [], originals: 1 };
  return [after, idle, { ...after, resumed: true, resumeID: child.id, boundary: true },
    { ...idle, afterCount: 2, boundaries: ['completed'], originals: 0 }].map(row => structuredClone(row));
}

test('the original marker survives compaction and a different resume prompt', () => {
  verify(sample());
});

function bridgeSample() {
  const events = sample().flatMap(event => {
    if (event.stage === 'after') return [event];
    delete event.paths;
    return [event, structuredClone(event)];
  });
  const folder = '/records/dispatch';
  const rows = [true, false, true, false].map(sent => ({
    event: 'stop', session_id: 'ses_root', agent_id: 'ses_child', agent_type: 'general',
    sent_back: sent, sent_back_for: sent ? ['handoff'] : [], delivered: 'missing', handoffs_written: 0,
  }));
  const turns = ['FIRST', 'FINAL'].flatMap(result => [
    { session: 'ses_child', text: `Missing \`${folder}/start-general.json\`. The hook will not write it.` },
    { session: 'ses_root', text: `<background-result kind="subagent" sessionID="ses_child" state="completed" description="Check launch marker">
${result}
</background-result>` },
  ]);
  return { events, rows, folder, turns, snapshots: [[], [], [], [], []] };
}

test('bridge requires one original-marker correction per turn and the corrected parent results', () => {
  verifyBridge(bridgeSample());
  for (const change of [
    proof => { proof.events[3].boundary = false; },
    proof => { proof.events[4].originals = 1; },
    proof => { proof.rows[2].sent_back_for = ['marker']; },
    proof => { proof.rows[3].sent_back = true; },
    proof => { proof.turns[2].text = proof.turns[2].text.replace('start-general', 'resume-general'); },
    proof => { proof.turns[2].text += ' and resume-general.json'; },
    proof => { proof.turns[2].session = 'ses_other'; },
    proof => { proof.turns[3].text = proof.turns[1].text; },
    proof => { proof.turns[3].text = proof.turns[3].text.replace('ses_child', 'ses_other'); },
    proof => { proof.rows[1].handoffs_written = 1; },
    proof => { proof.snapshots[2].push('resume-general.json'); },
  ]) {
    const proof = bridgeSample();
    change(proof);
    assert.throws(() => verifyBridge(proof), assert.AssertionError);
  }
});

function freshSample(second = 'ses_fresh') {
  const proof = bridgeSample();
  const { events, rows, turns, snapshots } = proof;
  for (const event of events.slice(3)) event.child.id = second;
  Object.assign(events[3], { resumed: false, outputID: second, metadataID: second });
  delete events[3].resumeID;
  events.splice(3, 0, { stage: 'retired', sessionID: 'ses_root',
    text: 'FIRST completed in chat. Retire that assignment; do not resume it.' });
  for (const row of rows.slice(2)) row.agent_id = second;
  for (const index of [2, 0]) {
    rows.splice(index, 0, { event: 'dispatch', session_id: 'ses_root', agent_id: rows[index].agent_id,
      agent_type: 'general', resumed: false });
  }
  turns[2].session = second;
  turns[2].text = turns[2].text.replace('start-general', 'fresh-general');
  turns[3].text = turns[3].text.replace('ses_child', second);
  for (const snapshot of snapshots.slice(2)) snapshot.push('start-general.json');
  return { ...proof, lifecycle: ['ses_child', 'compaction', second] };
}

test('scripted retirement requires a fresh same-role launch after compaction, not a resumed or replayed assignment', () => {
  verifyBridge(freshSample(), true);
  assert.throws(() => verifyBridge(freshSample('ses_child'), true), assert.AssertionError);
  for (const change of [
    p => { p.events[3].text = 'READY'; },
    p => { p.events[3].sessionID = 'ses_child'; },
    p => { p.events[4].resumed = true; },
    p => { p.events[4].boundary = false; },
    p => { p.events[5].originals = 1; },
    p => { p.rows[3].resumed = true; },
    p => { p.rows[4].sent_back = false; },
    p => { p.rows[5].delivered = 'file'; },
    p => { p.lifecycle.push('ses_child'); },
    p => { p.snapshots[2] = []; },
    p => { p.turns[2].text = p.turns[0].text; },
    p => { p.turns[2].text += ' start-general.json'; },
    p => { p.turns[3].text = p.turns[1].text; },
    p => { p.turns.push(p.turns[3]); },
  ]) {
    const proof = freshSample();
    change(proof);
    assert.throws(() => verifyBridge(proof, true), assert.AssertionError);
  }
});

test('both tool results need matching IDs, running child status, completed tool, exact prompt and roles', () => {
  for (const index of [0, 2]) {
    for (const change of [{ outputID: 'ses_other' }, { metadataID: 'ses_other' }, { status: 'running' },
      { outputStatus: 'completed' }, { metadataStatus: 'completed' }, { exact: false }, { target: 'explore' },
      { agent: 'general' }, { resumeID: 'ses_other' }, { resumed: index === 0 }]) {
      const rows = sample();
      Object.assign(rows[index], change);
      assert.throws(() => verify(rows), assert.AssertionError);
    }
  }
});

test('idle must observe the completed hook on the same parent and child before any awaits', () => {
  for (const change of [
    rows => { rows[1].afterCount = 0; },
    rows => { rows[3].afterCount = 1; },
    rows => { rows[1].paths = []; },
    rows => { rows[3].paths = ['/fixture/dispatch/resume-general.json']; },
    rows => { rows[2].boundary = false; },
    rows => { rows[3].originals = 1; },
    rows => { rows[3].child.created++; },
    rows => { rows[2].root.created++; },
    rows => rows.forEach(row => { row.child.parentID = 'ses_other'; }),
    rows => rows.forEach(row => { row.child.created = 9; }),
    rows => rows.forEach(row => { delete row.root.created; }),
  ]) {
    const rows = sample();
    change(rows);
    assert.throws(() => verify(rows), assert.AssertionError);
  }
});
