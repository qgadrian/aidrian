import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import test from 'node:test';

import { recordOverrule } from '../plugins/aidrian/lib/review/run.mjs';
import { recordPass } from './attest-fixture.mjs';
import { readLocalState, recordFile } from '../plugins/aidrian/lib/review/state.mjs';
import { repo } from './review-run-fixture.mjs';

const at = { flow: 'booking', invariant: 'unspecified' };
const answer = (verdict) => ({ ...at, verdict, evidence: 'src/booking/a.js:1', reason: 'it saves with no lock' });
const holds = async () => ({ status: 'done', findings: [], verdicts: [answer('holds')], dropped: [] });

test('an overrule carries across a clean merge, on a machine that holds the posted record alone', async (t) => {
  const flows = { booking: { files: ['src/booking/**'], require: ['agent:code-reviewer', 'agent:security-engineer'] } };
  const r = repo(t, { baseConfig: { version: 1, github: { maxReviewRounds: 5 }, review: { flows } }, change: (write) => write('src/booking/a.js', '1\n') });
  const first = await r.step({ exec: holds });
  for (const pass of first.dispatch) {
    const verdict = answer(pass.agent === 'security-engineer' ? 'violated' : 'holds');
    recordPass(r.project, { pr: 7, repo: 'o/r', pass: pass.pass, head: first.head, reviewer: pass.agent, findings: 0, fixed: 0, verdictsText: JSON.stringify([verdict]) });
  }
  await r.step({ exec: holds });
  recordOverrule(r.project, { pr: 7, repo: 'o/r', ...at, head: first.head, by: 'Tester', reason: 'the caller locks' });
  assert.equal((await r.step({ exec: holds })).status, 'received');

  // Another machine, which holds the posted record alone.
  rmSync(recordFile(r.project, 7, 'o/r'));
  r.git('switch', '-q', 'main');
  r.write('src/other.js', '1\n');
  r.commit();
  r.git('switch', '-q', 'feat');
  r.git('merge', '-q', '--no-edit', 'main');
  const merged = await r.step({ exec: holds });
  assert.deepEqual([merged.status, merged.carried_from, merged.round], ['received', undefined, 1], 'every result is reused, so no round opens');
  assert.ok(merged.plan.reasons.includes("the record holds an overrule or a judge's acceptance: the merge from main carries no review"), JSON.stringify(merged.plan.reasons));
  assert.deepEqual(readLocalState(r.project, 7).disputes.items, [{ ...at, carried_from: first.head, support: {
    version: 1,
    inputs: [
      { pass: 'agent:code-reviewer:booking', reviewer: 'code-reviewer', head: first.head },
      { pass: 'agent:security-engineer:booking', reviewer: 'security-engineer', head: first.head },
      { pass: 'engine:codex-local', reviewer: 'codex-local', head: first.head },
    ],
    backers: [
      { pass: 'agent:code-reviewer:booking', verdict: 'holds' },
      { pass: 'engine:codex-local', verdict: 'holds' },
    ],
  } }]);
});
