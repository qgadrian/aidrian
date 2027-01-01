import assert from 'node:assert/strict';
import { helperStep, setupSteps } from './opencode-setup-trace.mjs';

export const traceStage = 'Session tracker guard trace failed.';

export function verifyTrackerTrace(trace, statuses) {
  const steps = trace.map(row => [row.step, row.script, row.status]);
  // The session guards route the blocking tool hook and the start, so the setup publishes its receipt.
  assert.deepEqual(steps.splice(0, 2), setupSteps(6, 'registered'), traceStage);
  assert.deepEqual(steps.shift(), ['run', 'hook-session-start.mjs', 0], traceStage);
  // The prompt runs the advisory prompt helper once the start has run.
  assert.deepEqual(steps.shift(), helperStep, traceStage);
  for (const status of statuses) {
    // Only the two before-call hooks for this call run in parallel.
    assert.deepEqual(steps.splice(0, 2).sort(), [
      ['run', 'hook-agent-gates.mjs', 0], ['run', 'hook-tracker-pre.mjs', status],
    ], traceStage);
    const outcome = status === 2 ? ['refuse', undefined, 'hook'] : ['run', 'hook-tracker-post.mjs', 0];
    assert.deepEqual(steps.shift(), outcome, traceStage);
  }
  assert.deepEqual(steps, [['run', 'hook-stop.mjs', 0]], traceStage);
}
