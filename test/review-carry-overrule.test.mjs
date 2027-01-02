import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import test from 'node:test';

import { reviewProblem } from '../plugins/aidrian/lib/pr-auto-merge.mjs';
import { lastSignoff } from '../plugins/aidrian/lib/review-gate.mjs';
import { answersFor, citationProblem, flowState } from '../plugins/aidrian/lib/review/flows.mjs';
import { recordFindings } from '../plugins/aidrian/lib/review/findings.mjs';
import { postedCopy } from '../plugins/aidrian/lib/review/publish.mjs';
import { recordOverrule } from '../plugins/aidrian/lib/review/run.mjs';
import { recordPass } from './attest-fixture.mjs';
import { emptyState, readLocalState, recordFile, writeLocalState } from '../plugins/aidrian/lib/review/state.mjs';
import { holdsAll, repo, summaryOf } from './review-run-fixture.mjs';

const AGENTS = ['agent:code-reviewer', 'agent:security-engineer'];
const answer = (verdict) => ({ flow: 'booking', invariant: 'unspecified', verdict, evidence: 'src/booking/a.js:1', reason: 'it saves with no lock' });
// The independent model, which reads the whole change again after any push, answering `verdict`.
const engine = (verdict) => async () => ({ status: 'done', findings: [], verdicts: [answer(verdict)], dropped: [] });

test('withdrawing independent support reopens genuinely completed own-head and carried overrulings', async (t) => {
  const flows = { booking: { files: ['src/booking/**'], require: AGENTS } };
  // process-proof: real review steps must validate the citations, complete the dispute, and carry its ruling over history.
  const r = repo(t, { baseConfig: { version: 1, github: { maxReviewRounds: 5 }, review: { flows } }, change: (write) => write('src/booking/a.js', '1\n') });
  const first = await r.step({ exec: engine('cannot_verify') });
  const backer = first.dispatch.find((pass) => pass.agent === 'code-reviewer');
  for (const pass of first.dispatch) {
    recordPass(r.project, { pr: 7, repo: 'o/r', pass: pass.pass, head: first.head, reviewer: pass.agent, findings: 0, fixed: 0,
      verdictsText: pass === backer ? holdsAll(pass, 'src/booking/a.js:1') : JSON.stringify([answer('violated')]) });
  }
  assert.equal((await r.step({ exec: engine('cannot_verify') })).status, 'fix_required');
  recordOverrule(r.project, { pr: 7, repo: 'o/r', flow: 'booking', invariant: 'unspecified', head: first.head, by: 'Tester', reason: 'caller locks' });
  assert.equal((await r.step({ exec: engine('cannot_verify') })).status, 'received');
  const own = readLocalState(r.project, 7);
  // A second genuine completion backs the same violation with not_affected, rather than fabricated authority.
  recordPass(r.project, { pr: 7, repo: 'o/r', pass: backer.pass, head: first.head, reviewer: backer.agent, findings: 0, fixed: 0,
    verdictsText: JSON.stringify([answer('not_affected')]) });
  assert.equal((await r.step({ exec: engine('cannot_verify') })).status, 'received');
  r.write('src/app.js', 'export const app = 2;\n');
  r.commit();
  assert.equal((await r.step({ exec: engine('cannot_verify') })).status, 'received');
  const carried = readLocalState(r.project, 7);
  assert.equal(carried.disputes.items[0].carried_from, first.head);
  const target = recordFile(r.project, 7, 'o/r');
  for (const [label, completed] of [['own head', own], ['carry', carried]]) {
    const backing = completed.passes[backer.pass];
    const verdicts = Object.values(completed.passes).flatMap((pass) => pass.verdicts.map((verdict) => ({ ...verdict, reviewer: pass.reviewer })));
    assert.deepEqual([...new Set(verdicts.filter((v) => ['holds', 'not_affected'].includes(v.verdict)).map((v) => v.reviewer))], [backer.agent], 'no third reviewer can hide withdrawal of the only independent support');
    assert.equal(backing.verdicts[0].verdict, label === 'carry' ? 'not_affected' : 'holds');
    assert.equal(flowState([{ id: 'unspecified' }], verdicts, (evidence) => citationProblem(evidence, { root: r.project.root, head: completed.outcome.head }), new Set(['unspecified'])).signed, true, label);
    for (const [name, replacement, reviewer, expected] of [
      ['cannot verify', [answer('cannot_verify')], backer.agent, 'incomplete'],
      ['empty', [], backer.agent, 'incomplete'],
      ['omitted', null, backer.agent, 'incomplete'],
      ['changed citation', backing.verdicts.map((v) => ({ ...v, evidence: 'src/booking/a.js:2' })), backer.agent, 'incomplete'],
      ['lost reviewer independence', backing.verdicts, 'security-engineer', 'incomplete'],
      ['identical support', backing.verdicts, backer.agent, 'received'],
    ]) {
      await t.test(`${label}: ${name}`, () => {
        writeFileSync(target, JSON.stringify(completed));
        recordPass(r.project, { pr: 7, repo: 'o/r', pass: backer.pass, head: backing.head, reviewer, findings: 0, fixed: 0,
          verdictsText: replacement === null ? null : JSON.stringify(replacement) });
        const saved = readLocalState(r.project, 7);
        assert.equal(saved.outcome.status, expected);
        assert.notEqual(saved.passes[backer.pass].recording, backing.recording, 'identical backing is allowed a fresh recording');
        assert.deepEqual(saved.overrulings, completed.overrulings, 'no ruling is deleted or replaced');
        assert.ok(answersFor(saved, saved.overrulings[0], true), 'the violated identities did not change');
        if (['cannot verify', 'empty', 'omitted'].includes(name)) {
          const current = Object.values(saved.passes).flatMap((pass) => pass.verdicts.map((verdict) => ({ ...verdict, reviewer: pass.reviewer })));
          assert.equal(flowState([{ id: 'unspecified' }], current, () => null, new Set(['unspecified'])).signed, false, 'the ruling alone cannot close this invariant');
        }
      });
    }
  }
});

test('an overrule carries over a push that touches nothing the flow covers, and a new violated verdict asks again', async (t) => {
  const flows = { booking: { files: ['src/booking/**'], require: AGENTS } };
  const r = repo(t, { baseConfig: { version: 1, github: { maxReviewRounds: 5 }, review: { flows } }, change: (write) => write('src/booking/a.js', '1\n') });
  const first = await r.step({ exec: engine('holds') });
  const attest = (pass, violated = pass.agent === 'security-engineer') => {
    const verdictsText = violated ? JSON.stringify([answer('violated')]) : holdsAll(pass, 'src/booking/a.js:1');
    recordPass(r.project, { pr: 7, repo: 'o/r', pass: pass.pass, head: first.head, reviewer: pass.agent, findings: 0, fixed: 0, verdictsText });
  };
  for (const pass of first.dispatch) attest(pass);
  // As an older release recorded them: the step gives each result an id before it lists the dispute.
  const older = readLocalState(r.project, 7);
  for (const result of Object.values(older.passes)) delete result.recording;
  writeLocalState(r.project, older);
  const disputed = await r.step({ exec: engine('holds') });
  assert.deepEqual([disputed.status, disputed.flows?.[0].disputed], ['fix_required', ['unspecified']]);
  const overrule = (head, by = 'Tester', more = {}) => recordOverrule(r.project, { pr: 7, repo: 'o/r', flow: 'booking', invariant: 'unspecified', head, by, reason: 'the lock is taken by the caller', ...more });
  const [violator, other] = ['security-engineer', 'code-reviewer'].map((agent) => first.dispatch.find((pass) => pass.agent === agent));
  const stale = /the violated verdicts on invariant unspecified of flow booking are not the ones the review of [0-9a-f]{7} of o\/r#7 listed: run/u;
  attest(other, true);
  assert.throws(() => overrule(first.head, 'Tester', { dryRun: true }), stale, 'every listed verdict stands, beside one the dispute never listed');
  attest(other);
  const hashed = readLocalState(r.project, 7);
  assert.match(hashed.disputes.items[0].answers.join(), /^[0-9a-f]{16}$/u, 'the older result has an id');
  hashed.disputes.items[0].answers = 'e'.repeat(64);
  assert.equal(answersFor(hashed, hashed.disputes.items[0], true), false, 'a digest an earlier build saved answers nothing');
  overrule(first.head, 'Tester', { dryRun: true });
  // A pass the record did not hold lands between the command's read and its write, in the very millisecond of the write
  // the command read.
  const onDisk = recordFile(r.project, 7, 'o/r');
  const before = JSON.parse(readFileSync(onDisk, 'utf8'));
  const late = { ...before.passes[violator.pass], at: before.updatedAt, recording: 'f'.repeat(16) };
  const landing = Object.assign(new String('the caller locks'), { toString: () => {
    writeFileSync(onDisk, JSON.stringify({ ...before, revision: before.revision + 1, passes: { ...before.passes, late } }));
    return 'the caller locks';
  } });
  assert.throws(() => overrule(first.head, 'Tester', { reason: landing }), /the review record of o\/r#7 changed while this command ran, so nothing was recorded: run the command again/u);
  assert.equal(readLocalState(r.project, 7).overrulings, undefined, 'nothing is written');
  writeFileSync(onDisk, JSON.stringify(before));
  attest(violator);
  assert.throws(() => overrule(first.head, 'judge:critic'), stale, 'the same words recorded again need a fresh dispute');
  await r.step({ exec: engine('holds') });
  overrule(first.head);
  assert.equal((await r.step({ exec: engine('holds') })).status, 'received');
  attest(other);
  assert.equal(readLocalState(r.project, 7).outcome.status, 'received', 'an unrelated holds attest preserves the own-head ruling the step counted');

  r.write('src/app.js', 'export const app = 2;\n');
  const pushed = r.commit();
  const carried = await r.step({ exec: engine('holds') });
  assert.equal(carried.status, 'received', JSON.stringify(carried));
  const state = readLocalState(r.project, 7);
  assert.deepEqual(state.disputes, { head: pushed, items: [{ flow: 'booking', invariant: 'unspecified', carried_from: first.head, support: {
    version: 1,
    inputs: state.planNote.current.map((pass) => ({ pass, reviewer: state.planNote.passes[pass].reviewer, head: state.passes[pass].head })),
    backers: state.planNote.current.filter((pass) => state.passes[pass].verdicts.some((v) => v.flow === 'booking' && v.verdict === 'holds'))
      .map((pass) => ({ pass, verdict: 'holds' })),
  } }] });
  assert.deepEqual(state.overrulings.map((each) => each.head), [first.head], 'the ruling itself stays on the head it was made on');
  assert.throws(() => overrule(pushed, 'judge:critic'), new RegExp(`already stands on ${pushed.slice(0, 7)} of o/r#7: it carried from ${first.head.slice(0, 7)}`, 'u'), 'nothing is left to settle, for a judge either');
  assert.ok(summaryOf(r).includes(`- the overrule of booking/unspecified on \`${first.head.slice(0, 7)}\` carries to head \`${pushed.slice(0, 7)}\`: the change since touches nothing the flow covers`), summaryOf(r));
  assert.equal(reviewProblem(state, pushed), null, 'auto-merge reads the finished review, as it does with a ruling on its own head');
  recordPass(r.project, { pr: 7, repo: 'o/r', pass: other.pass, head: pushed, reviewer: other.agent, findings: 0, fixed: 0,
    verdictsText: JSON.stringify([answer('holds')]) });
  assert.equal(readLocalState(r.project, 7).outcome.status, 'incomplete', 'reattesting backing evidence on a different head needs the next step to validate it');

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
  // The ruling of `on` answered `basis`, and the record now holds the violated results `now`.
  const last = (on, now = basis.answers, ruling = basis) => lastSignoff({
    ...state([{ ...item, ...(on === head ? basis : { carried_from: on }) }]), overrulings: [{ ...item, head: on, ...ruling }],
    passes: Object.fromEntries(now.map((recording, i) => [i, { recording, verdicts: [answer('violated')] }])),
  }, { pr: 7, repo: 'o/r', head });
  for (const on of [head, from]) {
    assert.deepEqual(last(on, basis.answers.toReversed()), { flow: 'booking', head });
    assert.throws(() => last(on, ['c'.repeat(16), 'f'.repeat(16)]), /has a disputed invariant/u, 'a verdict recorded again since the review');
    assert.throws(() => last(on, [...basis.answers, 'f'.repeat(16)]), /has a disputed invariant/u, 'one more since');
  }
  assert.deepEqual(last(head, basis.answers, {}), { flow: 'booking', head }, 'a ruling an older release wrote, on its own head');
  assert.throws(() => last(from, basis.answers, {}), /has a disputed invariant/u);
  const note = { version: 1, revision: 1, pr: 7, repo: 'o/r', planNote: { head, passes: {}, pairs: [item] } };
  const record = { ...note, ...state([{ ...item, carried_from: from }, { ...item, ...basis }]), overrulings: [{ ...item, head: from, ...basis }] };
  const posted = (visibility, checker) => postedCopy(record, { reading: { visibility, inside: true }, names: [], ...(checker ? { checker } : {}) });
  const open = posted('PUBLIC', { allows: () => true });
  assert.deepEqual([open.copy.disputes.items, open.copy.overrulings, open.withheld], [[{ ...item, carried_from: from }, { ...item, answers: [] }], [{ ...item, head: from, answers: [] }], 0], 'no file list and no result id on a public copy');
  assert.deepEqual(posted('PRIVATE', { allows: () => true }).copy.overrulings, record.overrulings);
  const digest = { ...item, answers: 'e'.repeat(64) };
  const { copy } = postedCopy({ ...note, ...state([digest]), overrulings: [digest] }, { reading: { visibility: 'PRIVATE', inside: true }, names: [], checker: { allows: () => true } });
  assert.deepEqual([copy.disputes.items, copy.overrulings], [[{ ...item, answers: [] }], [{ ...item, answers: [] }]], 'no digest of a verdict, and no ruling that reads as an older release`s');
  assert.deepEqual(posted('PRIVATE', { allows: (text) => text !== 'src/b.js' }).copy.overrulings, [{ ...item, head: from, answers: basis.answers }], 'a list with a file withheld is left out whole');
  const cut = posted('PRIVATE', { allows: (text) => text !== basis.answers[1] }).copy;
  assert.deepEqual([cut.disputes.items[1], cut.overrulings], [{ ...item, ...basis, answers: [] }, [{ ...item, head: from, ...basis, answers: [] }]], 'an id withheld leaves an empty list');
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
