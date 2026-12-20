import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { reportHash } from '../plugins/aidrian/lib/dispatch-rows.mjs';
import { candidateRoutes, verifyPackageChild } from '../scripts/opencode-package-child-proof.mjs';

test('candidate injection is confined to optional session guards and refuses a second insertion', () => {
  const defaults = 'export const GUARDS = Object.freeze([]);\n';
  const source = `${defaults}export const SESSION_GUARDS = Object.freeze([\n  ...GUARDS,\n]);`;
  const updated = candidateRoutes(source);
  assert.equal(updated, source.replace('\n  ...GUARDS',
    "\n  Object.freeze({ event: 'SubagentStop', script: 'hook-subagent-stop.mjs', fixture: 'subagent-stop' }),\n  ...GUARDS"));
  assert.throws(() => candidateRoutes(updated));
  assert.throws(() => candidateRoutes(defaults));
});

function sample(guarded, clean) {
  const root = { sessionID: 'ses_root' };
  const child = { sessionID: 'ses_child', parentID: root.sessionID };
  const ids = { session_id: root.sessionID, agent_id: child.sessionID, agent_type: 'general' };
  const dispatch = { event: 'dispatch', ...ids, main_thread: true, resumed: false,
    description: 'Check idle delivery', prompt_sha256: reportHash('CHILD_PROBE') };
  const missing = 'docs/idle-proof-missing.md';
  const result = clean ? 'CHILD_INITIAL' : guarded ? 'CHILD_REVISED' : `Wrote \`${missing}\`.`;
  const stop = { event: 'stop', ...ids, delivered: 'chat', paths: [], sent_back: false, sent_back_for: [], output_sha256: reportHash(result) };
  const blocked = { ...stop, delivered: 'missing', paths: [missing], sent_back: true, sent_back_for: ['missing_file'], output_sha256: null };
  const rootStop = { script: 'hook-stop.mjs', step: 'run', status: 0 };
  const childStop = { ...rootStop, script: 'hook-subagent-stop.mjs' };
  const correction = guarded && !clean;
  const first = { sessionID: child.sessionID, users: ['CHILD_PROBE'] };
  return {
    guarded, clean,
    events: [child, ...(correction ? [child] : []), root],
    rows: [dispatch, ...(correction ? [blocked] : []), ...(guarded ? [stop] : [])],
    trace: [
      ...(correction ? [{ ...childStop, status: 2 }, { step: 'send-back', status: 'stop' }] : []),
      guarded ? childStop : { ...rootStop, step: 'skip', status: 'subagent' }, rootStop,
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

for (const [guarded, clean, name] of [[false, false, 'default'], [true, false, 'guarded missing file'], [true, true, 'guarded clean']]) {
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

test('default must explicitly skip child idle and have no child hook or telemetry stop', () => {
  for (const change of [
    p => p.trace.shift(),
    p => p.trace.push({ script: 'hook-subagent-stop.mjs', step: 'run', status: 0 }),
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
