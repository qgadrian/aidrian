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
