import '../scripts/test-state.mjs';
import { summaryBody } from '../plugins/aidrian/lib/review/state.mjs';

export function privateSupportCopy(state, hidden = ['src/app.js:1']) {
  const post = { reading: { visibility: 'PRIVATE', inside: true }, checker: { allows: (text) => !hidden.includes(text) } };
  return { reading: post.reading, remote: [{ id: 1, author_association: 'MEMBER',
    body: summaryBody({ ...state, revision: state.revision + 10 }, null, 'received', post) }] };
}

export function withDuplicateSupport(state, head) {
  withCountedSupport(state, head);
  state.passes.backer.verdicts.push({ ...state.passes.backer.verdicts[0], evidence: 'src/app.js:2' });
  return state;
}

export function privateRerecordedSupport(state) {
  const newer = structuredClone(state);
  newer.passes.backer.recording = 'new-backing-recording';
  newer.passes.backer.verdicts[0].evidence = 'src/app.js:2';
  return privateSupportCopy(newer, ['src/app.js:2']);
}

// Persisted authority for consumer and locked-write tests; review-carry-overrule exercises real completing steps.
export function withCountedSupport(state, head, contaminated = false) {
  const pair = { flow: 'pay', invariant: 'total' };
  const result = (reviewer, verdict, recording) => ({
    head, reviewer, recording, findings: 0, open: 0,
    verdicts: [{ ...pair, verdict, evidence: 'src/app.js:1', reason: 'checked total' }],
  });
  Object.assign(state, {
    outcome: { ...state.outcome, head, status: 'received' },
    planNote: { head, current: ['critic', 'backer'], passes: { critic: { reviewer: 'critic' }, backer: { reviewer: 'backer' } }, pairs: [pair] },
    passes: { critic: result('critic', 'violated', 'violated-recording'), backer: result('backer', 'holds', 'backing-recording') },
    disputes: { head, items: [{ ...pair, answers: ['violated-recording'], support: {
      version: 1,
      inputs: [{ pass: 'critic', reviewer: 'critic', head }, { pass: 'backer', reviewer: 'backer', head }],
      backers: [{ pass: 'backer', verdict: 'holds' }],
    } }] },
    invariants: { head, items: [] },
    overrulings: [{ ...pair, head, answers: ['violated-recording'] }],
  });
  if (contaminated) {
    state.planNote.current.push('other-flow');
    state.planNote.passes['other-flow'] = { reviewer: 'backer' };
    state.passes['other-flow'] = result('backer', 'violated', 'other-flow-recording');
    for (const entry of [state.disputes.items[0], state.overrulings[0]]) entry.answers = ['other-flow-recording', 'violated-recording'];
  }
  return state;
}
