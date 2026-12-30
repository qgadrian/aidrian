import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { reportHash } from '../plugins/aidrian/lib/dispatch-rows.mjs';
import { verifyPackageChild } from '../scripts/opencode-package-child-proof.mjs';
import { GUARDS, SESSION_GUARDS } from '../plugins/aidrian/opencode/routes.mjs';

// The probe installs the committed plugin as a package and runs it both ways. What it can show about child idle rests on
// the registry a default install uses: the child stop is in it, and the option adds no second one, so the two installs
// differ in the five tool routes alone and the probe's two cases are the same child route twice.
test('the default package registry admits exactly one child stop guard, and the option adds none', () => {
  const child = row => row.event === 'SubagentStop';
  assert.deepEqual(GUARDS.filter(child), [
    { event: 'SubagentStop', script: 'hook-subagent-stop.mjs', fixture: 'subagent-stop' },
  ]);
  assert.deepEqual(SESSION_GUARDS.filter(child), GUARDS.filter(child));
});

function sample(guarded, clean) {
  const root = { sessionID: 'ses_root' };
  const child = { sessionID: 'ses_child', parentID: root.sessionID };
  const ids = { session_id: root.sessionID, agent_id: child.sessionID, agent_type: 'general' };
  const dispatch = { event: 'dispatch', ...ids, main_thread: true, resumed: false,
    description: 'Check idle delivery', prompt_sha256: reportHash('CHILD_PROBE') };
  const missing = 'docs/idle-proof-missing.md';
  const result = clean ? 'CHILD_INITIAL' : 'CHILD_REVISED';
  const stop = { event: 'stop', ...ids, delivered: 'chat', paths: [], sent_back: false, sent_back_for: [], output_sha256: reportHash(result) };
  const blocked = { ...stop, delivered: 'missing', paths: [missing], sent_back: true, sent_back_for: ['missing_file'], output_sha256: null };
  const rootStop = { script: 'hook-stop.mjs', step: 'run', status: 0 };
  const childStop = { ...rootStop, script: 'hook-subagent-stop.mjs' };
  const correction = !clean;
  const first = { sessionID: child.sessionID, users: ['CHILD_PROBE'] };
  return {
    guarded, clean,
    events: [child, ...(correction ? [child] : []), root],
    rows: [dispatch, ...(correction ? [blocked] : []), stop],
    trace: [
      ...(correction ? [{ ...childStop, status: 2 }, { step: 'send-back', status: 'stop' }] : []),
      childStop, rootStop,
    ],
    requests: [
      { ...root, users: ['Run the probe'] }, first,
      ...(correction ? [{ ...first, users: [...first.users, `Report names \`${missing}\`, which does not exist.`] }] : []),
      { ...root, users: ['Run the probe', `<background-result kind="subagent" sessionID="ses_child" state="completed" description="Check idle delivery">
${result}
</background-result>`] },
    ],
  };
}

for (const [guarded, clean, name] of [[false, false, 'default missing file'], [true, false, 'guarded missing file'], [true, true, 'guarded clean']]) {
  test(`${name}: require root Stop and the exact parent result without leaked corrections`, () => {
    verifyPackageChild(sample(guarded, clean));
    for (const change of [
      p => p.trace.pop(),
      p => { p.trace.at(-1).status = 2; },
      p => p.trace.push({ step: 'send-back', status: 'stop' }),
      p => p.requests.at(-1).users.unshift('Synthetic correction'),
      p => { p.requests.at(-1).users[1] = p.requests.at(-1).users[1].replace('ses_child', 'ses_other'); },
      p => { p.requests.at(-1).sessionID = 'ses_child'; },
      p => { p.rows[0].resumed = true; },
    ]) {
      const proof = sample(guarded, clean);
      change(proof);
      assert.throws(() => verifyPackageChild(proof), assert.AssertionError);
    }
  });
}

// What the default install must show now that child idle is in its registry: the child stop ran, root Stop skipped
// nothing for want of a route, and the correction reached the child once. A run that skips the child idle, or that
// records no `stop` row for it, is the state this change exists to end, so it fails here.
test('a default install must run the child stop, skip no idle, and record its stop row', () => {
  for (const change of [
    p => { p.trace = p.trace.filter(r => r.script !== 'hook-subagent-stop.mjs'); },
    p => p.trace.push({ script: 'hook-stop.mjs', step: 'skip', status: 'subagent' }),
    p => { p.rows = p.rows.filter(r => r.event !== 'stop'); },
    p => p.rows.push({ event: 'stop' }),
    p => p.requests.splice(2, 0, p.requests[1]),
  ]) {
    const proof = sample(false, false);
    change(proof);
    assert.throws(() => verifyPackageChild(proof), assert.AssertionError);
  }
});

test('guarded correction must reach the dispatched child once for the missing file', () => {
  for (const change of [
    p => { p.requests[2].sessionID = 'ses_root'; },
    p => p.requests.splice(2, 1),
    p => { p.rows[1].sent_back_for = ['marker']; },
    p => { p.requests.at(-1).users[1] = p.requests.at(-1).users[1].replace('CHILD_REVISED', 'CHILD_INITIAL'); },
  ]) {
    const proof = sample(true, false);
    change(proof);
    assert.throws(() => verifyPackageChild(proof), assert.AssertionError);
  }
});
