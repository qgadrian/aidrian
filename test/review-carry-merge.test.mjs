import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { recordPass } from '../plugins/aidrian/lib/review/run.mjs';
import { readLocalState, writeLocalState } from '../plugins/aidrian/lib/review/state.mjs';
import { repo } from './review-run-fixture.mjs';

const at = { flow: 'booking', invariant: 'unspecified' };
const answer = (verdict) => ({ ...at, verdict, evidence: 'src/booking/a.js:1', reason: 'it saves with no lock' });
const holds = async () => ({ status: 'done', findings: [], verdicts: [answer('holds')], dropped: [] });

test('a clean merge carries a review that stood on a judge`s ruling only while both switches are on', async (t) => {
  const review = { unattendedSignoff: { allow: true }, flows: { booking: { files: ['src/booking/**'], require: ['agent:code-reviewer', 'agent:security-engineer'] } } };
  const r = repo(t, { baseConfig: { version: 1, github: { maxReviewRounds: 5 }, review }, change: (write) => write('src/booking/a.js', '1\n') });
  // A step on a machine whose own switch is `word`.
  const step = (word) => r.step({ exec: holds, project: { ...r.project, localUnattendedSignoff: word } });
  const first = await step('on');
  for (const pass of first.dispatch) {
    const verdict = pass.agent === 'security-engineer' ? 'violated' : 'holds';
    recordPass(r.project, { pr: 7, repo: 'o/r', pass: pass.pass, head: first.head, reviewer: pass.agent, findings: 0, fixed: 0, verdictsText: JSON.stringify([answer(verdict)]) });
  }
  const state = readLocalState(r.project, 7);
  state.overrulings = [{ ...at, head: first.head, by: 'judge:critic', reason: 'the caller locks', at: new Date().toISOString() }];
  writeLocalState(r.project, state, { repo: 'o/r' });
  assert.equal((await step('on')).status, 'received');
  r.git('switch', '-q', 'main');
  r.write('src/other.js', '1\n');
  r.commit();
  r.git('switch', '-q', 'feat');
  r.git('merge', '-q', '--no-edit', 'main');
  const carried = await step('on');
  assert.deepEqual([carried.status, carried.carried_from], ['received', first.head]);
  const off = await step('off');
  assert.deepEqual([off.status, off.carried_from, off.flows?.[0].disputed], ['fix_required', undefined, ['unspecified']]);
  assert.ok(off.plan.reasons.some((reason) => reason.startsWith('a judge\'s ruling no longer counts (this machine has not turned it on')), JSON.stringify(off.plan.reasons));
});
