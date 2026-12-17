import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

// Full autonomy's residual stand-in (lib/review/residual-filed.mjs), its writer and what it rests on: a finding above
// low that the disposition table accepted on its reviewer's axes merges, in the Human's place, once it is filed as a
// follow-up issue and a fresh product-manager judge, proven from the dispatch log, accepted it.
// residual-filed-merge.test.mjs reads it at merge.

import { readFileSync } from 'node:fs';
import path from 'node:path';

import { briefMark, dispatchRow } from '../plugins/aidrian/lib/dispatch-rows.mjs';
import { stepAcceptedHeld } from '../plugins/aidrian/lib/review/findings.mjs';
import { briefFor, judgeEvidence, residualFor, residualHash, residualsAt, RESIDUAL_FILED, verdictOf } from '../plugins/aidrian/lib/review/residual-filed.mjs';
import { SUBSTITUTE_LABEL, substitutedRow } from '../plugins/aidrian/lib/review/round-cap-filed.mjs';
import { emptyState, readLocalState } from '../plugins/aidrian/lib/review/state.mjs';
import { check as findingsFiled, RESIDUAL_REASON } from '../plugins/aidrian/lib/rules/findings-filed.mjs';
import { CHECKS, HEAD, repo, TEAM, trailOf } from './merge-trust-fixture.mjs';
import { runFixture } from './project-start-fixture.mjs';
import { BASE_OID, fileResiduals, IDS, ISSUE, JUDGE, received, RESIDUALS, SESSION, sha256, standIn, T0, tableAccepted } from './residual-filed-fixture.mjs';
import { optIn, passedTrail, team } from './round-cap-filed-fixture.mjs';

const stateOf = (edit) => {
  const state = emptyState(7, 'acme/notes');
  edit(state);
  return state;
};

test('residualsAt: table acceptances medium at their peak with an id, never a security finding, a late low marked security, or a high', () => {
  const at = (findings, edit = () => {}) => residualsAt(stateOf((state) => {
    received(findings)(state);
    edit(state);
  }), HEAD);
  assert.deepEqual(at(RESIDUALS), { ok: true, residuals: [{ id: 'R2-1', title: 'issueR21', file: 'src/a.js', line: 10, peak: 'medium' }] });
  assert.match(at([tableAccepted('R2-1', 'medium', { security: true })]).why, /finding R2-1 is a security finding/u);
  assert.match(at([tableAccepted('R2-1', 'medium', { settled_severity: 'high' })]).why, /finding R2-1 was high at its peak, above medium/u);
  assert.match(at(RESIDUALS, (state) => state.rounds.push({ head: HEAD, at: T0, open: 0, findings: [{ id: 'R2-1', severity: 'critical' }] })).why, /was critical at its peak/u, 'an earlier copy');
  assert.match(at([{ ...tableAccepted('R2-1', 'low', { security: true }), accepted_by: 'late-round' }]).why, /the late-round rule accepted finding R2-1, a low finding marked security/u);
  assert.match(at([tableAccepted('R2-1'), { ...tableAccepted('R2-2'), id: undefined }]).why, /with no id/u);
  assert.match(at(RESIDUALS, (state) => {
    state.planNote = { passes: { 'agent:code-reviewer': { security: true } } };
  }).why, /security finding/u, 'a security pass');
  assert.match(at([]).why, /accepted no finding that only the Human lets merge/u);
  assert.match(at(RESIDUALS, (state) => {
    state.outcome.status = 'fix_required';
  }).why, /neither received its result nor stopped at its round limit/u);
});

test('stepAcceptedHeld leaves out only the table acceptances `covered` names', () => {
  const state = stateOf(received([tableAccepted('R2-1'), tableAccepted('R2-2'), { ...tableAccepted('R2-3', 'low', { security: true }), accepted_by: 'late-round' }]));
  assert.deepEqual(stepAcceptedHeld(state).map((each) => each.id), ['R2-1', 'R2-2', 'R2-3']);
  assert.deepEqual(stepAcceptedHeld(state, { covered: new Set(['R2-1', 'R2-3']) }).map((each) => each.id), ['R2-2', 'R2-3'], 'a late low is never covered');
});

test('the dispatch log keeps a brief`s mark and the hash of its prompt, never its text', () => {
  const brief = '<!-- aidrian-brief: residual-judge acme/notes#7 abc -->\nJudge these.';
  const row = dispatchRow({ tool_input: { subagent_type: 'aidrian:product-manager', prompt: brief }, tool_response: { agentId: 'a1' } }, { env: {} });
  assert.deepEqual([row.brief_mark, row.prompt_sha256, row.dispatcher], ['residual-judge acme/notes#7 abc', sha256(brief), 'main']);
  assert.doesNotMatch(JSON.stringify(row), /Judge these/u);
  assert.equal(briefMark('Judge these.\n<!-- aidrian-brief: x -->'), null, 'only the first line marks a brief');
  assert.equal(dispatchRow({ agent_id: 'sub-1', agent_type: 'aidrian:harness-mechanic', tool_input: { prompt: brief }, tool_response: {} }, { env: {} }).dispatcher, 'aidrian:harness-mechanic', 'a subagent\'s dispatch names it');
});

test('judgeEvidence: one fresh product-manager of this head`s brief, by this session`s main thread, after the brief, its last stop ended', () => {
  const brief = '<!-- aidrian-brief: m -->\nbrief';
  const issued = '2026-11-18T09:10:00.000Z';
  const until = Date.parse('2026-11-18T10:00:00Z');
  const hash = 'a'.repeat(64);
  const dispatch = { event: 'dispatch', ts: '2026-11-18T09:31:00.000Z', session_id: SESSION, dispatcher: 'main', agent_id: JUDGE, agent_type: 'aidrian:product-manager', background: false, duration_ms: 60_000, prompt_sha256: sha256(brief), brief_mark: 'm' };
  const stop = { event: 'stop', ts: '2026-11-18T09:30:59.000Z', session_id: SESSION, agent_id: JUDGE, sent_back: false, output_sha256: hash };
  const evidence = (rows, over = {}) => judgeEvidence({ log: { rows, skipped: 0 }, mark: 'm', brief, issued, until, judge: JUDGE, session: SESSION, dispatcher: 'main', ...over });
  assert.deepEqual(evidence([stop, dispatch]), { hash });
  assert.deepEqual(evidence([{ ...stop, ts: '2026-11-18T09:30:30.000Z', sent_back: true, output_sha256: null }, stop, dispatch]), { hash }, 'a stop the hook sent back, then its end');
  for (const [name, rows, over, pattern] of [
    ['no dispatch', [stop], {}, /holds no dispatch of a judge/u],
    ['two judges for the head', [stop, dispatch, { ...dispatch, agent_id: 'judge-2' }], {}, /holds 2 dispatches with this head's brief/u],
    ['another agent type, as a fork', [stop, { ...dispatch, agent_type: 'general-purpose' }], {}, /no fresh product-manager/u],
    ['another prompt', [stop, { ...dispatch, prompt_sha256: sha256('other') }], {}, /another brief/u],
    ['another judge named', [stop, dispatch], { judge: 'judge-9' }, /another agent than --judge names/u],
    ['another session', [stop, dispatch], { session: 'sess-2' }, /not dispatched by this session/u],
    ['a subagent of the session dispatched it', [stop, { ...dispatch, dispatcher: 'aidrian:harness-mechanic' }], {}, /dispatched by a subagent/u],
    ['a foreground judge that started before the brief, though its row came after', [stop, { ...dispatch, duration_ms: 30 * 60_000 }], {}, /not dispatched between its brief and the verdict/u],
    ['a foreground dispatch with no duration', [stop, { ...dispatch, duration_ms: null }], {}, /does not say when the judge started/u],
    ['a resumed judge', [{ ...stop, ts: '2026-11-18T09:30:10.000Z' }, stop, dispatch], {}, /resumed/u],
    ['a stop in another session', [{ ...stop, session_id: 'sess-2' }, dispatch], {}, /stopped in another session/u],
    ['a last stop sent back', [{ ...stop, sent_back: true, output_sha256: null }, dispatch], {}, /did not end its work/u],
    ['a last stop with no report', [{ ...stop, output_sha256: null }, dispatch], {}, /did not end its work/u],
    ['no stop', [dispatch], {}, /holds no stop of the judge/u],
  ]) assert.match(evidence(rows, over).problem ?? '', pattern, name);
});

test('verdictOf: every residual accepted by its id and hash, for this head and record; a refusal named', () => {
  const residuals = [{ id: 'R2-1', title: 't', file: 'f', line: 1, peak: 'medium' }];
  const answer = (verdict, over = {}) => JSON.stringify({ head: HEAD, record: 'r', residuals: [{ id: 'R2-1', hash: residualHash(residuals[0]), verdict }], ...over });
  const read = (text) => verdictOf(text, { head: HEAD, record: 'r', residuals });
  assert.deepEqual(read(answer('accept')), { accepted: true });
  assert.deepEqual(read(`\`\`\`json\n${answer('accept')}\n\`\`\``), { accepted: true }, 'in one fenced block');
  assert.deepEqual(read(answer('refuse')), { refused: 'the judge refused finding R2-1' });
  assert.match(read(answer('accept', { record: 'other' })).problem, /does not answer this head and record/u);
  assert.match(read(answer('accept', { residuals: [{ id: 'R2-1', hash: 'x', verdict: 'accept' }] })).problem, /does not answer finding R2-1/u);
  assert.match(read('not json').problem, /no JSON verdict/u);
});

test('aidrian pr file-residuals prints the brief, records it, then records the stand-in once the judge`s own report accepts every residual', async (t) => {
  const r = repo(t, team());
  r.record(received());
  const project = optIn(r, true);
  const trail = passedTrail(r);
  const { brief, folder, filed, file } = await standIn(t, r, project, trail);
  assert.match(brief, /^<!-- aidrian-brief: residual-judge acme\/notes#7 abcdef1234567890abcdef1234567890abcdef12 -->\n/u);
  assert.match(brief, /- R2-1 \(hash [0-9a-f]{64}\): "issueR21" at src\/a.js:10, medium/u);
  assert.ok(brief.includes(`base branch main at commit ${BASE_OID}`), brief);
  assert.doesNotMatch(brief, /Handoff file/u, 'the judge writes no file: its final report is the verdict');
  // The base commit's decision records, the ADR and the doc with a marker, are copied where the brief names them.
  assert.equal(readFileSync(path.join(folder, 'docs/adr/0001-money.md'), 'utf8'), '# Money\n');
  assert.match(readFileSync(path.join(folder, 'docs/product/refunds.md'), 'utf8'), /Refunds take 14 days/u);
  assert.equal(filed.code, 0);
  assert.deepEqual(filed.out.substitute, { kind: RESIDUAL_FILED, head: HEAD, follow_up: { issue: 'acme/notes#9', url: ISSUE.url }, findings: IDS, comment: 101 });
  assert.deepEqual(filed.writes.labels, [[7, [SUBSTITUTE_LABEL]], [9, [SUBSTITUTE_LABEL]]]);
  assert.match(filed.writes.comments[0], /^<!-- aidrian-substitute:residual-filed abcdef1234567890abcdef1234567890abcdef12 -->/u);
  const state = readLocalState(r.project, 7);
  const entry = residualFor(state, HEAD);
  assert.deepEqual([entry.findings, entry.brief, entry.judge, entry.session, entry.dispatcher], [IDS, sha256(brief), JUDGE, SESSION, 'main']);
  assert.equal(entry.verdict, readFileSync(file, 'utf8').trim());
  assert.equal(briefFor(state, HEAD).base, BASE_OID);
  // A second brief for the head is refused: a head takes one judge only.
  await assert.rejects(fileResiduals(t, project, ['--brief'], { trail }), /the judge's brief of head abcdef1 was issued already/u);
});

test('aidrian pr file-residuals refuses, and records nothing, wherever the Human still decides', async (t) => {
  const r = repo(t, team());
  const unbotted = JSON.stringify(team({ github: { ...CHECKS, autoMerge: TEAM, reviewer: null } }));
  const changes = (file, changeType = 'MODIFIED') => trailOf(r.text, { files: [{ path: file, changeType }, { path: 'src/app.js', changeType: 'MODIFIED' }], filesTotal: 2 });
  for (const [name, { enabled = true, findings = RESIDUALS, trail = null, host } = {}, pattern] of [
    ['full autonomy off', { enabled: false }, /full autonomy is off/u],
    ['no review bot set', { trail: trailOf(unbotted, { comments: [] }) }, /no review bot is set/u],
    ['a high residual', { findings: [tableAccepted('R2-1', 'high')] }, /finding R2-1 is a security finding|was high/u],
    ['a host that does not record judge dispatch', { host: { name: 'codex', capabilities: {} } }, /does not confirm a judge's dispatch/u],
    ['an ADR the pull request adds', { trail: changes('docs/adr/0002-refunds.md', 'ADDED') }, /changes "docs\/adr\/0002-refunds.md", a decision record or ADR/u],
  ]) {
    r.record(received(findings));
    const project = optIn(r, enabled);
    await assert.rejects(fileResiduals(t, project, ['--brief'], { trail: trail ?? passedTrail(r), ...(host ? { host } : {}) }), pattern, name);
    assert.equal(readLocalState(r.project, 7).substitutes, undefined, `${name}: nothing recorded`);
    assert.equal(readLocalState(r.project, 7).residualBriefs, undefined, `${name}: no brief recorded`);
  }
});

test('a subagent never runs aidrian pr file-residuals', (t) => {
  const r = repo(t, team());
  for (const command of ['aidrian pr file-residuals 7 --brief', 'aidrian pr file-residuals 7 --issue 9 --judge j', "echo 'aidrian pr file-residuals 7' | bash"]) {
    assert.equal(findingsFiled(command, { cwd: r.dir, input: { agent_id: 'agent-1' } }), RESIDUAL_REASON, command);
    assert.equal(findingsFiled(command, { cwd: r.dir, input: {} }), null, `${command}: the main session runs it`);
  }
});

test('a project run takes at most RESIDUAL_MERGES pull requests on the residual stand-in, counted under the ledger`s lock', (t) => {
  const fx = runFixture(t);
  const substitute = (pr) => ({ kind: RESIDUAL_FILED, head: HEAD, issue: `acme/notes#${pr + 100}`, findings: IDS });
  for (const pr of [1, 2, 3]) assert.equal(substitutedRow({ home: fx.project, run: 'launch', pr, head: HEAD, substitute: substitute(pr), limit: 3 }), null);
  assert.match(substitutedRow({ home: fx.project, run: 'launch', pr: 4, head: HEAD, substitute: substitute(4), limit: 3 }), /merged 3 pull requests on a residual-filed stand-in already, its most \(3\)/u);
  assert.equal(substitutedRow({ home: fx.project, run: 'launch', pr: 2, head: HEAD, substitute: substitute(2), limit: 3 }), null, 'a pull request already counted');
  assert.equal(fx.rows().filter((row) => row.event === 'substituted').length, 4);
  // The round cap's stand-in keeps no budget of its own.
  assert.equal(substitutedRow({ home: fx.project, run: 'launch', pr: 5, head: HEAD, substitute: { ...substitute(5), kind: 'round-cap-filed' } }), null);
});
