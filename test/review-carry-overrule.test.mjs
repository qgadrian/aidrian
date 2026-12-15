import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { reviewProblem } from '../plugins/aidrian/lib/pr-auto-merge.mjs';
import { lastSignoff } from '../plugins/aidrian/lib/review-gate.mjs';
import { recordFindings } from '../plugins/aidrian/lib/review/findings.mjs';
import { postedCopy } from '../plugins/aidrian/lib/review/publish.mjs';
import { recordOverrule, recordPass } from '../plugins/aidrian/lib/review/run.mjs';
import { emptyState, readLocalState, writeLocalState } from '../plugins/aidrian/lib/review/state.mjs';
import { holdsAll, repo, summaryOf } from './review-run-fixture.mjs';

const AGENTS = ['agent:code-reviewer', 'agent:security-engineer'];
const answer = (verdict) => ({ flow: 'booking', invariant: 'unspecified', verdict, evidence: 'src/booking/a.js:1', reason: 'it saves with no lock' });
// The independent model, which reads the whole change again after any push, answering `verdict`.
const engine = (verdict) => async () => ({ status: 'done', findings: [], verdicts: [answer(verdict)], dropped: [] });

test('an overrule carries over a push that touches nothing the flow covers, and a new violated verdict asks again', async (t) => {
  const flows = { booking: { files: ['src/booking/**'], require: AGENTS } };
  const r = repo(t, { baseConfig: { version: 1, github: { maxReviewRounds: 5 }, review: { flows } }, change: (write) => write('src/booking/a.js', '1\n') });
  const first = await r.step({ exec: engine('holds') });
  const attest = (pass) => {
    const verdictsText = pass.agent === 'security-engineer' ? JSON.stringify([answer('violated')]) : holdsAll(pass, 'src/booking/a.js:1');
    recordPass(r.project, { pr: 7, repo: 'o/r', pass: pass.pass, head: first.head, reviewer: pass.agent, findings: 0, fixed: 0, verdictsText });
  };
  for (const pass of first.dispatch) attest(pass);
  // As an older release recorded them: the step gives each result an id before it lists the dispute.
  const older = readLocalState(r.project, 7);
  for (const result of Object.values(older.passes)) delete result.recording;
  writeLocalState(r.project, older);
  const disputed = await r.step({ exec: engine('holds') });
  assert.deepEqual([disputed.status, disputed.flows?.[0].disputed], ['fix_required', ['unspecified']]);
  const overrule = (head, by = 'Tester') => recordOverrule(r.project, { pr: 7, repo: 'o/r', flow: 'booking', invariant: 'unspecified', head, by, reason: 'the lock is taken by the caller' });
  const violator = first.dispatch.find((pass) => pass.agent === 'security-engineer');
  attest(violator);
  for (const by of ['Tester', 'judge:critic']) assert.throws(() => overrule(first.head, by), /a violated verdict on invariant unspecified of flow booking was recorded again since the review/u, 'the same words recorded again need a fresh dispute');
  await r.step({ exec: engine('holds') });
  overrule(first.head);

  r.write('src/app.js', 'export const app = 2;\n');
  const pushed = r.commit();
  const carried = await r.step({ exec: engine('holds') });
  assert.equal(carried.status, 'received', JSON.stringify(carried));
  const state = readLocalState(r.project, 7);
  assert.deepEqual(state.disputes, { head: pushed, items: [{ flow: 'booking', invariant: 'unspecified', carried_from: first.head }] });
  assert.deepEqual(state.overrulings.map((each) => each.head), [first.head], 'the ruling itself stays on the head it was made on');
  for (const by of ['Tester', 'judge:critic']) assert.throws(() => overrule(pushed, by), new RegExp(`already stands on ${pushed.slice(0, 7)} of o/r#7: it carried from ${first.head.slice(0, 7)}`, 'u'), `nothing is left for ${by} to settle`);
  assert.ok(summaryOf(r).includes(`- the overrule of booking/unspecified on \`${first.head.slice(0, 7)}\` carries to head \`${pushed.slice(0, 7)}\`: the change since touches nothing the flow covers`), summaryOf(r));
  assert.equal(reviewProblem(state, pushed), null, 'auto-merge reads the finished review, as it does with a ruling on its own head');

  r.write('src/app.js', 'export const app = 3;\n');
  const again = r.commit();
  const open = await r.step({ exec: engine('violated') });
  assert.deepEqual([open.status, open.flows?.[0].disputed], ['fix_required', ['unspecified']], 'nobody ruled on the new verdict');
  assert.deepEqual(open.flows[0].overrule, [`aidrian pr signoff 7 --flow booking --overrule unspecified --head ${again} --reason "<why>"`]);
  assert.equal(readLocalState(r.project, 7).disputes.items[0].carried_from, undefined);
});

test('--last takes a dispute a carried ruling settles, and the posted record keeps where it came from', () => {
  const [from, head] = ['a'.repeat(40), 'b'.repeat(40)];
  const item = { flow: 'booking', invariant: 'unspecified' };
  const basis = { answers: ['c'.repeat(16), 'd'.repeat(16)], covered: ['src/a.js', 'src/b.js'] };
  const state = (items) => ({ signoffable: { head, flows: ['booking'] }, outcome: { status: 'human_required', head }, disputes: { head, items } });
  assert.throws(() => lastSignoff(state([item]), { pr: 7, repo: 'o/r', head }), /has a disputed invariant/u);
  assert.deepEqual(lastSignoff(state([{ ...item, carried_from: from }]), { pr: 7, repo: 'o/r', head }), { flow: 'booking', head });
  const ruledOn = (answers) => ({ ...state([{ ...item, ...basis }]), overrulings: [{ ...item, head, answers }] });
  assert.deepEqual(lastSignoff(ruledOn(basis.answers), { pr: 7, repo: 'o/r', head }), { flow: 'booking', head });
  assert.throws(() => lastSignoff(ruledOn(['f'.repeat(16)]), { pr: 7, repo: 'o/r', head }), /has a disputed invariant/u, 'a ruling on verdicts replaced since');
  const note = { version: 1, revision: 1, pr: 7, repo: 'o/r', planNote: { head, passes: {}, pairs: [item] } };
  const record = { ...note, ...state([{ ...item, carried_from: from }, { ...item, ...basis }]), overrulings: [{ ...item, head: from, ...basis }] };
  const posted = (visibility, checker) => postedCopy(record, { reading: { visibility, inside: true }, names: [], ...(checker ? { checker } : {}) });
  const open = posted('PUBLIC', { allows: () => true });
  assert.deepEqual([open.copy.disputes.items, open.copy.overrulings, open.withheld], [[{ ...item, carried_from: from }, item], [{ ...item, head: from }], 0], 'no file list and no result id on a public copy');
  assert.deepEqual(posted('PRIVATE', { allows: () => true }).copy.overrulings, record.overrulings);
  const digest = { ...item, answers: 'e'.repeat(64) };
  const { copy } = postedCopy({ ...note, ...state([digest]), overrulings: [digest] }, { reading: { visibility: 'PRIVATE', inside: true }, names: [], checker: { allows: () => true } });
  assert.deepEqual([copy.disputes.items, copy.overrulings], [[item], [item]], 'no digest of a verdict, only a list of ids');
  assert.deepEqual(posted('PRIVATE', { allows: (text) => text !== 'src/b.js' }).copy.overrulings, [{ ...item, head: from, answers: basis.answers }], 'a list with a file withheld is left out whole');
  assert.deepEqual(posted('PRIVATE', { allows: (text) => text !== basis.answers[1] }).copy.overrulings, [{ ...item, head: from, covered: basis.covered }], 'and one with a result withheld');
});

test('each recording of a result gets its own id, and a result read again keeps it', () => {
  const state = emptyState(7, 'o/r');
  const result = { head: 'a'.repeat(40), reviewer: 'code-reviewer', findings: 0, open: 0, verdicts: [answer('violated')] };
  const id = (from, options) => recordFindings(state, 'p', from, options).recording;
  const first = id(result);
  assert.match(first, /^[0-9a-f]{16}$/u);
  assert.equal(id(state.passes.p, { kept: true }), first);
  assert.notEqual(id({ ...result, recording: first }), first, 'the same words recorded again, whatever id they claim');
});
