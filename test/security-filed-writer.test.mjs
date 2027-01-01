import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

// Full autonomy's security stand-in through `aidrian pr file-residuals <PR> --security` (lib/review/residual-filed.mjs):
// what it records, what is final for the head, what it refuses before a brief is spent, and what it shows of a security
// finding on a public repository and in the posted copy. security-filed.test.mjs tests each rule alone.

import { postedCopy } from '../plugins/aidrian/lib/review/publish.mjs';
import { keepStandIns } from '../plugins/aidrian/lib/review/record-merge.mjs';
import { briefFor, residualFor, RESIDUALS, SECURITY } from '../plugins/aidrian/lib/review/residual-filed.mjs';
import { SUBSTITUTE_LABEL } from '../plugins/aidrian/lib/review/round-cap-filed.mjs';
import { readLocalState } from '../plugins/aidrian/lib/review/state.mjs';
import { CHECKS, HEAD, repo, TEAM, trailOf } from './merge-trust-fixture.mjs';
import { fileResiduals, gitReads, received, refuseAll, standIn, tableAccepted } from './residual-filed-fixture.mjs';
import { BOT, capped, finding, optIn, passedTrail, team } from './round-cap-filed-fixture.mjs';
import { answerHead, answering, CITATION, fixedText, ISSUE, lateLow, secure, SECURITY_JUDGE } from './security-filed-fixture.mjs';

const BRIEF = ['--security', '--brief'];
const recordOf = (r) => readLocalState(r.project, 7);

test('a security-engineer`s cited acceptance is recorded under its own kind, with the issue labelled security, beside the residuals` own judge', async (t) => {
  answerHead(t);
  const r = repo(t, team());
  r.record(received([tableAccepted('R2-5'), lateLow()]));
  const on = optIn(r, true);
  const { brief, filed } = await secure(t, r, on, passedTrail(r));
  assert.match(brief, /^<!-- aidrian-brief: security-judge acme\/notes#7 [0-9a-f]{40} -->\nYou are the security-engineer judge/u);
  assert.match(brief, /- R2-1 \(hash [0-9a-f]{64}\): "issueR21" at "src\/a.js":10, low: "What R2-1 breaks\."/u);
  assert.doesNotMatch(brief, /R2-5/u, 'the residual is another judge`s');
  assert.ok(brief.includes(`${'b'.repeat(40)}...${HEAD}`), 'the range to read');
  assert.deepEqual([filed.code, filed.out.substitute.kind, filed.out.substitute.findings], [0, 'security-filed', ['R2-1']]);
  assert.deepEqual(filed.writes.labels, [[7, [SUBSTITUTE_LABEL]], [9, [SUBSTITUTE_LABEL, 'security']]]);
  // The residuals keep a brief, a judge, and an entry of their own on the same head.
  const other = await standIn(t, r, on, passedTrail(r), { issue: { ...ISSUE, body: 'From #7: R2-5.' } });
  assert.deepEqual([other.filed.code, other.filed.out.substitute.findings], [0, ['R2-5']]);
  const state = recordOf(r);
  assert.deepEqual([SECURITY, RESIDUALS].map((kind) => residualFor(state, HEAD, kind).judge), [SECURITY_JUDGE, 'judge-1']);
  assert.notEqual(briefFor(state, HEAD, SECURITY).brief, briefFor(state, HEAD).brief);
  assert.deepEqual(state.residualVerdicts.map((each) => each.kind), ['security-filed', undefined]);
  await assert.rejects(fileResiduals(t, on, BRIEF, { trail: passedTrail(r) }), /the judge's brief of head abcdef1 was issued already/u);
});

test('a refusal is final: the word, or a citation the head`s tree does not bear out; another agent`s acceptance proves nothing', async (t) => {
  answerHead(t);
  for (const [name, over, pattern, recorded] of [
    ['a refusal', { report: refuseAll }, /the judge refused finding R2-1: a head takes one judge only, and its refusal is final/u, true],
    ['a citation that does not check', { report: answering({ verdict: 'acceptable', citation: { ...CITATION, line: 2 } }) }, /does not hold the quote on the line it names: a head takes one judge only, and its refusal is final/u, true],
    ['a finding called fixed', { report: answering({ verdict: 'fixed', citation: CITATION }) }, /the judge refused finding R2-1/u, true],
    ['a product-manager in its place', { agent: 'aidrian:product-manager' }, /no fresh security-engineer/u, false],
  ]) {
    const r = repo(t, team());
    r.record(received([lateLow()]));
    const on = optIn(r, true);
    await assert.rejects(secure(t, r, on, passedTrail(r), over), pattern, name);
    const state = recordOf(r);
    assert.equal(state.substitutes, undefined, `${name}: nothing stands`);
    assert.equal(state.residualVerdicts?.some((each) => each.kind === 'security-filed' && each.refused !== undefined) ?? false, recorded, name);
  }
});

test('a tree git cannot read refuses for now, and leaves the judge`s acceptance to stand on the next run', async (t) => {
  const r = repo(t, team());
  r.record(received([lateLow()]));
  const on = optIn(r, true);
  const plain = gitReads();
  let reads = 0;
  const unread = { ...plain, show: (rev, file) => {
    if (rev === HEAD && file === CITATION.file) {
      reads += 1;
      throw new Error('git cannot read it here, or not in time');
    }
    return plain.show(rev, file);
  } };
  await assert.rejects(secure(t, r, on, passedTrail(r), { reads: unread }), /git cannot read it here/u);
  assert.equal(reads, 1);
  assert.equal(recordOf(r).residualVerdicts, undefined, 'no refusal is recorded');
});

test('no brief is spent where the stand-in could not be recorded: no bot, full autonomy off, a security flow`s file, or a file that is no regular one', async (t) => {
  answerHead(t);
  const flows = { 'data-security': { files: ['src/a.js'], invariants: [{ id: 'd1', text: 'no row of another tenant' }] } };
  const unbotted = JSON.stringify(team({ github: { ...CHECKS, autoMerge: TEAM, reviewer: 'none' } }));
  const flowed = JSON.stringify(team({ review: { record: 'local', flows } }));
  const r = repo(t, team());
  for (const [name, { text = r.text, enabled = true, findings = [lateLow()] }, pattern] of [
    ['no review bot', { text: unbotted }, /no review bot is set/u],
    ['full autonomy off and the team\'s auto-merge off', { enabled: false, text: JSON.stringify(team({ github: { ...CHECKS, autoMerge: { ...TEAM, allow: false }, reviewer: BOT } })) }, /full autonomy is off \(.*\), and the team does not allow auto-merge/u],
    ['a security flow`s file, by the policies the trail gives, which this checkout lacks', { text: flowed }, /finding R2-1 is in a file of security flow data-security/u],
    ['a file gone at the head', { findings: [lateLow('R2-1', { file: 'src/gone.js' })] }, /the file of finding R2-1 is no regular file at this head/u],
    ['a high finding', { findings: [lateLow('R2-1', { severity: 'high' })] }, /R2-1 was high at its peak/u],
  ]) {
    r.record(received(findings));
    await assert.rejects(fileResiduals(t, optIn(r, enabled), BRIEF, { trail: trailOf(text) }), pattern, name);
    assert.equal(recordOf(r).residualBriefs, undefined, `${name}: no brief recorded`);
  }
});

test('on a public repository nothing the command writes or lets stand shows a security finding beyond its id', async (t) => {
  answerHead(t);
  const r = repo(t, team());
  r.record(received([lateLow()]));
  const on = optIn(r, true);
  const over = { visibility: () => 'PUBLIC' };
  // Names what the judge is told of it in other words, which no search for its text finds.
  const telling = { ...ISSUE, body: 'From #7: R2-1. Whoever guesses an id reads the notes of another tenant.' };
  // Told to add the pull request or the id to this one, the session would leave its text in the issue's history.
  const malformed = { ...ISSUE, title: 'Tenant leak', body: 'Whoever guesses an id reads the notes of another tenant.' };
  let labels = 0;
  await assert.rejects(secure(t, r, on, passedTrail(r), { issue: telling, over: { ...over, addLabels: () => (labels += 1) } }), /issue acme\/notes#9 files a security finding on a repository that is not private, and holds other text than it may: file one new open issue, with exactly the title "Follow-up/u);
  await assert.rejects(fileResiduals(t, on, ['--security', '--issue', '9', '--judge', SECURITY_JUDGE, '--verdict-file', `${r.root}/verdict.json`], { trail: passedTrail(r), issue: malformed, over: { ...over, addLabels: () => (labels += 1) } }), /holds other text than it may: file one new open issue/u);
  assert.deepEqual([labels, recordOf(r).substitutes], [0, undefined], 'nothing labelled or recorded');
  // The same judge's verdict stands once the issue holds the fixed text.
  const filed = await fileResiduals(t, on, ['--security', '--issue', '9', '--judge', SECURITY_JUDGE, '--verdict-file', `${r.root}/verdict.json`], { trail: passedTrail(r), issue: { ...ISSUE, ...fixedText() }, over });
  assert.equal(filed.code, 0);
  for (const text of ['issueR21', 'What R2-1', 'src/a.js']) assert.ok(!filed.writes.comments[0].includes(text), text);
  const told = /SECRET|issueR21|src\/a\.js|"verdict"|verdict_sha256|judge-sec|only an operator/u;
  const { copy } = postedCopy(recordOf(r), { reading: { visibility: 'PUBLIC', inside: true }, names: [] });
  assert.doesNotMatch(JSON.stringify([copy.substitutes, copy.residualBriefs, copy.residualVerdicts ?? null, copy.passes]), told);
  assert.deepEqual(copy.residualBriefs.map(({ kind, head }) => [kind, head]), [['security-filed', HEAD]], 'another machine reads which judge was spent');
});

test('the brief`s next gives the issue`s whole text unless the repository reads as private, under publicSecurity "full" too, and names the security command', async (t) => {
  answerHead(t);
  const { title, body } = fixedText();
  const given = `, with exactly the title ${JSON.stringify(title)} and the body ${JSON.stringify(body)}, and nothing of a finding there`;
  const shown = { review: { record: 'local', publish: { publicSecurity: 'full' } } };
  for (const [visibility, config, fixed] of [['PUBLIC', {}, true], ['PUBLIC', shown, true], [null, {}, true], ['PRIVATE', {}, false]]) {
    const r = repo(t, team(config));
    r.record(received([lateLow()]));
    const { out } = await fileResiduals(t, optIn(r, true), BRIEF, { trail: passedTrail(r), over: { visibility: () => visibility } });
    assert.equal(out.next.includes(given), fixed, `${visibility} ${JSON.stringify(config)}`);
    assert.match(out.next, /one fresh `security-engineer`.*`aidrian pr file-residuals 7 --security --issue/u);
  }
});

test('two kinds reserved in the same second on one head are two entries when two copies of the record merge', () => {
  const at = '2026-11-18T09:10:00.000Z';
  const base = { residualBriefs: [{ head: HEAD, at }] };
  keepStandIns(base, { residualBriefs: [{ kind: 'security-filed', head: HEAD, at, session: 's' }] });
  assert.deepEqual(base.residualBriefs, [{ head: HEAD, at }, { kind: 'security-filed', head: HEAD, at, session: 's' }]);
});

// The ruling of the merge-gate quorum (lesson 036115f1): with full autonomy off, the team's github.autoMerge.allow is the
// consent the security stand-in rests on, and every other floor of it holds as before.
test('with full autonomy off, the team`s auto-merge consent backs the security stand-in, and no other floor moves', async (t) => {
  answerHead(t);
  // process-proof: the security writer reads the cited file from the head's tree in a real checkout's git
  const r = repo(t, team());
  const off = optIn(r, false);
  const flows = { 'data-security': { files: ['src/a.js'], invariants: [{ id: 'd1', text: 'no row of another tenant' }] } };
  const capFinding = () => capped([finding('R2-1', 'medium', { security: true, body: 'What it breaks.' })]);
  // Each row records its review afresh, and a refusal records no brief, so one checkout serves every row.
  for (const [name, { text = r.text, record }, pattern] of [
    // A finding in a file a security flow selects stays with the Human, by the policies the trail gives.
    ['a security flow`s file', { text: JSON.stringify(team({ review: { record: 'local', flows } })), record: received([lateLow()]) }, /finding R2-1 is in a file of security flow data-security/u],
    // A security finding held only for being open at the round cap is the cap stand-in's, which full autonomy alone backs.
    ['a security finding open at the round cap', { record: capFinding() }, /the review stopped at the round cap with R2-1 listed open there, and only full autonomy's round cap stand-in clears a cap that holds an acceptance, so filing these security findings would not let the merge through, and full autonomy is off/u],
  ]) {
    r.record(record);
    await assert.rejects(fileResiduals(t, off, BRIEF, { trail: trailOf(text) }), pattern, name);
    assert.equal(recordOf(r).residualBriefs, undefined, `${name}: no brief recorded`);
  }
  // A late low marked security: the brief is issued, to one fresh security-engineer.
  r.record(received([lateLow()]));
  const { out } = await fileResiduals(t, off, BRIEF, { trail: passedTrail(r) });
  assert.equal(out.status, 'brief');
  assert.match(out.next, /dispatch one fresh `security-engineer`/u);
  // The same cap finding under full autonomy takes the route it always did.
  // process-proof: the judged store outlives a record and holds the head's one brief, so a second brief needs its own checkout
  const s = repo(t, team());
  s.record(capFinding());
  const { out: capOn } = await fileResiduals(t, optIn(s, true), BRIEF, { trail: passedTrail(s) });
  assert.equal(capOn.status, 'brief');
});
