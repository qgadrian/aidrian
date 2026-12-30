import '../scripts/test-state.mjs';

// Persisted authority for consumer and locked-write tests; review-carry-overrule exercises real completing steps.
export function withCountedSupport(state, head) {
  const pair = { flow: 'pay', invariant: 'total' };
  const result = (reviewer, verdict, recording) => ({
    head, reviewer, recording, findings: 0, open: 0,
    verdicts: [{ ...pair, verdict, evidence: 'src/app.js:1', reason: 'checked total' }],
  });
  Object.assign(state, {
    outcome: { head, status: 'received' },
    planNote: { head, current: ['critic', 'backer'], passes: { critic: { reviewer: 'critic' }, backer: { reviewer: 'backer' } }, pairs: [pair] },
    passes: { critic: result('critic', 'violated', 'violated-recording'), backer: result('backer', 'holds', 'backing-recording') },
    disputes: { head, items: [{ ...pair, answers: ['violated-recording'] }] },
    invariants: { head, items: [] },
    overrulings: [{ ...pair, head, answers: ['violated-recording'] }],
  });
  return state;
}
