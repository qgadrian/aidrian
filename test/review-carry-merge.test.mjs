import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import test from 'node:test';

import { recordOverrule, recordPass } from '../plugins/aidrian/lib/review/run.mjs';
import { readLocalState, recordFile } from '../plugins/aidrian/lib/review/state.mjs';
import { repo } from './review-run-fixture.mjs';

const at = { flow: 'booking', invariant: 'unspecified' };
const answer = (verdict, reason = 'it saves with no lock') => ({ ...at, verdict, evidence: 'src/booking/a.js:1', reason });
const holds = async () => ({ status: 'done', findings: [], verdicts: [answer('holds')], dropped: [] });

test('a clean merge is reviewed when the record holds a ruling: the ruling carries, from an adopted record too, until a verdict changes', async (t) => {
  const flows = { booking: { files: ['src/booking/**'], require: ['agent:code-reviewer', 'agent:security-engineer'] } };
  const r = repo(t, { baseConfig: { version: 1, github: { maxReviewRounds: 5 }, review: { flows } }, change: (write) => write('src/booking/a.js', '1\n') });
  const mergeMain = (file) => {
    r.git('switch', '-q', 'main');
    r.write(file, '1\n');
    r.commit();
    r.git('switch', '-q', 'feat');
    r.git('merge', '-q', '--no-edit', 'main');
  };
  const first = await r.step({ exec: holds });
  const attest = (pass, reason) => recordPass(r.project, { pr: 7, repo: 'o/r', pass: pass.pass, head: first.head, reviewer: pass.agent, findings: 0, fixed: 0, verdictsText: JSON.stringify([answer(pass.agent === 'security-engineer' ? 'violated' : 'holds', reason)]) });
  for (const pass of first.dispatch) attest(pass);
  await r.step({ exec: holds });
  recordOverrule(r.project, { pr: 7, repo: 'o/r', ...at, head: first.head, by: 'Tester', reason: 'the caller locks' });
  assert.equal((await r.step({ exec: holds })).status, 'received');

  // Another machine, which holds the posted record alone.
  rmSync(recordFile(r.project, 7, 'o/r'));
  mergeMain('src/other.js');
  const merged = await r.step({ exec: holds });
  assert.deepEqual([merged.status, merged.carried_from, merged.round], ['received', undefined, 1], 'every result is reused, so no round opens');
  assert.ok(merged.plan.reasons.includes('the record holds a ruling on an invariant: the merge from main carries no review'), JSON.stringify(merged.plan.reasons));
  assert.deepEqual(readLocalState(r.project, 7).disputes.items, [{ ...at, carried_from: first.head }]);

  attest(first.dispatch.find((pass) => pass.agent === 'security-engineer'), 'it reads a stale slot');
  mergeMain('src/more.js');
  const changed = await r.step({ exec: holds });
  assert.deepEqual([changed.status, changed.flows?.[0].disputed], ['fix_required', ['unspecified']], 'the ruling never answered the new verdict');
});
