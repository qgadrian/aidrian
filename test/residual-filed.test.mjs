import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

// Full autonomy's residual stand-in (lib/review/residual-filed.mjs), its writer and what it rests on: a finding above
// low that the disposition table accepted on its reviewer's axes merges, in the Human's place, once it is filed as a
// follow-up issue and a fresh product-manager judge, proven from the dispatch log, accepted it.
// residual-filed-merge.test.mjs reads it at merge.

import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { loadConfig } from '../plugins/aidrian/lib/config.mjs';
import { logPath, readLog } from '../plugins/aidrian/lib/dispatch-log.mjs';
import { owedRow } from '../plugins/aidrian/lib/dispatch-owed.mjs';
import { briefMark, dispatchRow } from '../plugins/aidrian/lib/dispatch-rows.mjs';
import { sessionIdentity } from '../plugins/aidrian/lib/hosts/index.mjs';
import { isJudged, JUDGED_FOLDER } from '../plugins/aidrian/lib/review/judged-store.mjs';
import { judgeMark } from '../plugins/aidrian/lib/review/judge-mark.mjs';
import { stepAcceptedHeld } from '../plugins/aidrian/lib/review/findings.mjs';
import { briefFor, capHolds, judgeEvidence, residualFor, residualHash, residualsAt, RESIDUAL_FILED, verdictOf } from '../plugins/aidrian/lib/review/residual-filed.mjs';
import { SUBSTITUTE_LABEL, substitutedRow } from '../plugins/aidrian/lib/review/round-cap-filed.mjs';
import { emptyState, readLocalState } from '../plugins/aidrian/lib/review/state.mjs';
import { check as findingsFiled, RESIDUAL_REASON } from '../plugins/aidrian/lib/rules/findings-filed.mjs';
import { CHECKS, HEAD, repo, TEAM, trailOf } from './merge-trust-fixture.mjs';
import { runFixture } from './project-start-fixture.mjs';
import { acceptAll, BASE_OID, ENV, fileResiduals, IDS, ISSUE, judged, JUDGE, received, RESIDUALS, SESSION, sha256, standIn, T0, tableAccepted } from './residual-filed-fixture.mjs';
import { BOT, capped, finding, optIn, passedTrail, team } from './round-cap-filed-fixture.mjs';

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
  assert.deepEqual(at(RESIDUALS), { ok: true, residuals: [{ id: 'R2-1', title: 'issueR21', file: 'src/a.js', line: 10, peak: 'medium', body: 'What R2-1 breaks.' }] });
  for (const [key, value] of [['body', undefined], ['body', ' '], ['title', undefined], ['file', undefined]]) {
    assert.match(at([tableAccepted('R2-1', 'medium', { [key]: value })]).why, new RegExp(`holds no ${key} of finding R2-1, so no judge can weigh it`, 'u'), key);
  }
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
  assert.deepEqual([row.brief_mark, row.prompt_sha256, row.dispatcher, row.main_thread], ['residual-judge acme/notes#7 abc', sha256(brief), 'main', true]);
  assert.doesNotMatch(JSON.stringify(row), /Judge these/u);
  assert.equal(briefMark('Judge these.\n<!-- aidrian-brief: x -->'), null, 'only the first line marks a brief');
  const nested = dispatchRow({ agent_id: 'sub-1', agent_type: 'aidrian:harness-mechanic', tool_input: { prompt: brief }, tool_response: {} }, { env: {} });
  assert.deepEqual([nested.dispatcher, nested.main_thread], ['aidrian:harness-mechanic', false], 'a subagent\'s dispatch names it');
  const longest = `residual-judge ${'o'.repeat(39)}/${'r'.repeat(100)}#${Number.MAX_SAFE_INTEGER} ${'a'.repeat(64)}`;
  assert.equal(briefMark(`<!-- aidrian-brief: ${longest} -->\nJudge these.`), longest, 'the longest mark of a repository');
  const resumed = (input, response) => dispatchRow({ tool_input: { prompt: brief, ...input }, tool_response: { agentId: 'a1', ...response } }, { env: {} }).resumed;
  assert.deepEqual([resumed(), resumed({ resume: 'a1' }), resumed({}, { resumedAgentId: 'a1' })], [false, true, true]);
});

test('judgeEvidence: one fresh product-manager of this head`s brief, by the main thread of the session that issued it, after the brief`s row, its last stop ended', () => {
  const brief = '<!-- aidrian-brief: m -->\nbrief';
  const hash = 'a'.repeat(64);
  const issued = { event: 'judge_brief', session_id: SESSION, brief_mark: 'm', prompt_sha256: sha256(brief) };
  const dispatch = { event: 'dispatch', session_id: SESSION, main_thread: true, resumed: false, agent_id: JUDGE, agent_type: 'aidrian:product-manager', prompt_sha256: sha256(brief), brief_mark: 'm' };
  const earlier = { ...dispatch, prompt_sha256: sha256('other'), brief_mark: null };
  const stop = { event: 'stop', session_id: SESSION, agent_id: JUDGE, sent_back: false, output_sha256: hash };
  const evidence = (rows, over = {}, skipped = 0) => judgeEvidence({ log: { rows, skipped }, mark: 'm', brief, judge: JUDGE, session: SESSION, ...over });
  assert.deepEqual(evidence([issued, stop, dispatch]), { hash });
  assert.deepEqual(evidence([issued, { ...stop, sent_back: true, output_sha256: null }, stop, dispatch]), { hash }, 'a stop the hook sent back, then its end');
  // The place in the log decides, never a time.
  assert.deepEqual(evidence([{ ...issued, ts: '2030-01-01T00:00:00.000Z' }, stop, { ...dispatch, ts: '2020-01-01T00:00:00.000Z' }]), { hash });
  for (const [name, rows, over, pattern] of [
    ['no row of the brief', [stop, dispatch], {}, /does not hold the row the judge's brief was issued with/u],
    ['a row of another brief', [{ ...issued, prompt_sha256: hash }, stop, dispatch], {}, /does not hold the row/u],
    ['a dispatch before the brief`s row', [dispatch, issued, stop], {}, /holds no dispatch of a judge/u],
    ['a brief another session issued', [{ ...issued, session_id: 'sess-2' }, stop, dispatch], {}, /issued by another session/u],
    ['no dispatch', [issued, stop], {}, /holds no dispatch of a judge/u],
    ['two judges for the head', [issued, stop, dispatch, { ...dispatch, agent_id: 'judge-2' }], {}, /holds 2 dispatches with this head's brief/u],
    ['another agent type, as a fork', [issued, stop, { ...dispatch, agent_type: 'general-purpose' }], {}, /no fresh product-manager/u],
    ['another prompt', [issued, stop, { ...dispatch, prompt_sha256: sha256('other') }], {}, /another brief/u],
    ['another judge named', [issued, stop, dispatch], { judge: 'judge-9' }, /another agent than --judge names/u],
    ['another session recording', [issued, stop, dispatch], { session: 'sess-2' }, /issued by another session/u],
    ['another session dispatching', [issued, stop, { ...dispatch, session_id: 'sess-2' }], {}, /not dispatched by the session that issued its brief/u],
    ['no session', [issued, stop, dispatch], { session: null }, /gives no session id/u],
    ['a subagent of the session dispatched it', [issued, stop, { ...dispatch, main_thread: false }], {}, /dispatched by a subagent/u],
    ['a row of an older plugin, which says nothing of the thread', [issued, stop, { ...dispatch, main_thread: undefined }], {}, /dispatched by a subagent/u],
    ['a judge dispatched again under another prompt', [issued, stop, dispatch, { ...dispatch, brief_mark: null }], {}, /dispatched more than once/u],
    ['a resumed judge', [issued, stop, stop, dispatch], {}, /resumed/u],
    ['a dispatch that resumed an agent', [issued, stop, { ...dispatch, resumed: true }], {}, /not known to be a fresh agent/u],
    ['a row of an older plugin, which says nothing of a resume', [issued, stop, { ...dispatch, resumed: undefined }], {}, /not known to be a fresh agent/u],
    ['a judge that worked before the brief', [stop, earlier, issued, stop, dispatch], {}, /not known to be a fresh agent/u],
    ['a judge whose earlier dispatch rotated out, its stop kept', [stop, issued, stop, dispatch], {}, /not known to be a fresh agent/u],
    ['a judge an earlier deny row alone names', [{ event: 'hook_deny', agent_id: JUDGE }, issued, stop, dispatch], {}, /not known to be a fresh agent/u],
    ['an earlier agent resumed by a message, which writes no dispatch', [stop, earlier, issued, stop], {}, /holds no dispatch of a judge/u],
    ['a stop in another session', [issued, { ...stop, session_id: 'sess-2' }, dispatch], {}, /stopped in another session/u],
    ['a last stop sent back', [issued, { ...stop, sent_back: true, output_sha256: null }, dispatch], {}, /did not end its work/u],
    ['a last stop with no report', [issued, { ...stop, output_sha256: null }, dispatch], {}, /did not end its work/u],
    ['no stop', [issued, dispatch], {}, /holds no stop of the judge/u],
  ]) assert.match(evidence(rows, over).problem ?? '', pattern, name);
  assert.match(evidence([issued, stop, dispatch], {}, 1).problem, /holds 1 row it cannot read/u);
  assert.deepEqual(evidence([{ ...stop, agent_id: 'other' }, issued, stop, dispatch]), { hash }, 'another agent`s earlier work');
});

test('verdictOf: every residual accepted by its id and hash, for this head and record; a refusal named', () => {
  const residuals = [{ id: 'R2-1', title: 't', file: 'f', line: 1, peak: 'medium', body: 'b' }];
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
  assert.match(brief, /- R2-1 \(hash [0-9a-f]{64}\): "issueR21" at "src\/a.js":10, medium: "What R2-1 breaks\."/u);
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
  assert.deepEqual([entry.findings, entry.brief, entry.judge, entry.session], [IDS, sha256(brief), JUDGE, SESSION]);
  assert.deepEqual(state.residualVerdicts.map((each) => [each.head, each.judge, each.report, each.refused, each.session]), [[HEAD, JUDGE, entry.verdict_sha256, undefined, SESSION]]);
  assert.equal(entry.verdict, readFileSync(file, 'utf8').trim());
  assert.equal(briefFor(state, HEAD).base, BASE_OID);
  // A second brief for the head is refused: a head takes one judge only.
  await assert.rejects(fileResiduals(t, project, ['--brief'], { trail }), /the judge's brief of head abcdef1 was issued already/u);
});

// The two refusals the judge-brief reminder's sha256 wording rests on (lib/stop-judge-brief.mjs, which tells a session
// meeting them that no retry reaches the reservation and to end the turn). Neither touches a repository's hash: both
// are string checks on a head against SHA_REF, 7 to 40 hex (lib/review/state.mjs), so no sha256 repository is needed
// to drive either. A change that let the command take such a head would leave that wording telling a session to stop
// for a reason no longer true, which is what these two hold.
test('a 64-hex head is refused as an argument and as the head the forge gives, before the mark is taken', async (t) => {
  // A stubbed state would show nothing about what these refusals did not spend, which the last two assertions read.
  // process-proof: the refusals must leave a real review record and a real dispatch log untouched.
  const r = repo(t, team());
  const project = optIn(r, true);
  const trail = passedTrail(r);
  r.record(received());
  const long = 'a'.repeat(64);
  // The argument check is the first statement of runFileResiduals, so this throws before the forge, the record or the
  // mark: nothing of the run below is reached, and no judge is spent.
  await assert.rejects(fileResiduals(t, project, ['--brief', '--head', long], { trail }),
    /--head must be a commit SHA/u);
  // The same rule applied to the head the forge answers with, through the fixture's own `change` stub: readCurrent
  // refuses it, so a repository whose heads are sha256 reaches no reservation even with no --head given at all.
  await assert.rejects(fileResiduals(t, project, ['--brief'],
    { trail, over: { change: () => ({ number: 7, headRefOid: long, baseRefName: 'main', url: 'https://github.com/acme/notes/pull/7' }) } }),
    /cannot read the pull request's head: the answer binds to one head/u);
  // Both refused before anything was spent, in all three of the stores a run of this command writes: the review
  // record `briefFor` reads, the dispatch log, and the one-time mark, which is a file of its own under `judged/` in
  // the state folder (review/judged-store.mjs judgedFile) and is the thing that refuses a second brief for a head —
  // so the first two say nothing about it, and a refusal that took the mark would spend the head with no reservation
  // to show for it.
  assert.equal(briefFor(readLocalState(r.project, 7), long), null);
  assert.equal(readLog(project, loadConfig(project).config).rows.some((row) => row?.event === 'judge_brief'), false);
  // Both marks a run of either call could have taken. `runFileResiduals` keys the mark to `current`, the head the
  // forge answers with, and never to `--head`: so the second call's mark is `long`, which its stub answers, and the
  // first call's is the fixture's own HEAD, which the default stub answers — naming only the first would leave the
  // argument-refusal path unwatched.
  for (const head of [long, HEAD]) {
    assert.equal(isJudged(project, loadConfig(project).config, judgeMark(RESIDUALS, 'acme/notes', 7, head)), false, head);
  }
});

// The command's own guarantee that its main thread ran it is lib/rules/findings-filed.mjs, a blocking Bash deny that a
// host on its default nonblocking route never runs, so the row carries the answer instead, as the owed row does.
test('the judge brief`s row carries main_thread as the owed row stamps it: the main thread`s true, a subagent`s false', async (t) => {
  // A real checkout with real remotes and a real review record is what reaches the append the field is stamped in, and
  // both runs below share this one repository.
  // process-proof: the row the command really wrote carries the field its own host answer produced.
  const r = repo(t, team());
  const project = optIn(r, true);
  const trail = passedTrail(r);
  // Each run is a head no one reserved or judged yet: a fresh record, no log, and no one-time mark of the run before it.
  const brief = async (env) => {
    r.record(received());
    rmSync(logPath(project), { force: true });
    rmSync(path.join(path.dirname(logPath(project)), JUDGED_FOLDER), { recursive: true, force: true });
    await fileResiduals(t, project, ['--brief'], { trail, env });
    return readLog(project, loadConfig(project).config).rows.find((row) => row.event === 'judge_brief');
  };
  // The expectation comes from the shipped owed writer over the same host environment, never from a second copy of the
  // rule written here: the two writers stamp one field and a later one spelled as, say, a truthiness test would answer
  // differently on a host that names an agent `''` or `0` while a case keyed to a literal true and false still passed.
  const owedSays = (env) => {
    const { session, agent } = sessionIdentity(env);
    return owedRow({ session, mainThread: agent === null || agent === undefined, repo: 'acme/notes', pr: 7, head: HEAD }).main_thread;
  };
  const agreed = async (env, expected, name) => {
    const row = await brief(env);
    assert.equal(row.main_thread, expected, name);
    assert.equal(row.main_thread, owedSays(env), `${name}: the brief's row and the owed row answer the same for this host`);
    return row;
  };
  await agreed(ENV, true, 'the session\'s main thread ran it');
  const nested = await agreed({ ...ENV, CLAUDE_CODE_AGENT: 'aidrian:orchestrator' }, false, 'a subagent of the same session ran it, and its shell shares the session id');
  assert.equal(nested.session_id, SESSION, 'which is why the field, not the id, tells them apart');
  assert.doesNotMatch(JSON.stringify(nested), /orchestrator/u, 'whether the host answered an agent name, never the name');
});

test('aidrian pr file-residuals refuses, and records nothing, wherever the Human still decides', async (t) => {
  const r = repo(t, team());
  const unbotted = JSON.stringify(team({ github: { ...CHECKS, autoMerge: TEAM, reviewer: null } }));
  // Neither consent: full autonomy off on this machine, and the team's auto-merge off on the branches the trail gives.
  const unmerged = JSON.stringify(team({ github: { ...CHECKS, autoMerge: { ...TEAM, allow: false }, reviewer: BOT } }));
  const changes = (file, changeType = 'MODIFIED') => trailOf(r.text, { files: [{ path: file, changeType }, { path: 'src/app.js', changeType: 'MODIFIED' }], filesTotal: 2 });
  for (const [name, { enabled = true, findings = RESIDUALS, trail = null, host } = {}, pattern] of [
    ['full autonomy off and the team\'s auto-merge off', { enabled: false, trail: trailOf(unmerged, { comments: [] }) }, /full autonomy is off \(.*\), and the team does not allow auto-merge \(github\.autoMerge\.allow on main\)/u],
    ['no review bot set', { trail: trailOf(unbotted, { comments: [] }) }, /no review bot is set/u],
    ['a high residual', { findings: [tableAccepted('R2-1', 'high')] }, /finding R2-1 is a security finding|was high/u],
    ['a residual whose description a copy withheld', { findings: [tableAccepted('R2-1', 'medium', { body: undefined })] }, /holds no body of finding R2-1, so no judge can weigh it/u],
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

test('a description that changes after the brief voids it: the judge read another', async (t) => {
  const r = repo(t, team());
  r.record(received());
  const project = optIn(r, true);
  const { out } = await fileResiduals(t, project, ['--brief'], { trail: passedTrail(r) });
  const { residualBriefs } = readLocalState(r.project, 7);
  r.record((state) => {
    received([tableAccepted('R2-1', 'medium', { body: 'It loses the order.' })])(state);
    state.residualBriefs = residualBriefs;
  });
  judged(project, { brief: out.brief, report: acceptAll(out.brief) });
  const file = path.join(r.root, 'verdict.json');
  writeFileSync(file, acceptAll(out.brief));
  await assert.rejects(fileResiduals(t, project, ['--issue', '9', '--judge', JUDGE, '--verdict-file', file], { trail: passedTrail(r) }), /the record or the decision settings changed since the judge's brief was issued/u);
  assert.equal(readLocalState(r.project, 7).substitutes, undefined);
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

// The ruling of the merge-gate quorum (lesson 036115f1): with full autonomy off, the team's github.autoMerge.allow on both
// branches is the consent this route rests on, and nothing else of the stand-in changes.
test('with full autonomy off, the team\'s auto-merge consent lets the residual stand-in issue its brief and record, and nothing else', async (t) => {
  // process-proof: the writer reads the head's tree and the base's decision records from a real checkout's git
  const r = repo(t, team({ autonomy: { full: { allow: false } } }));
  const off = optIn(r, false);
  // The same floors still hold with that consent: a high residual, and no bot pass of the head. Each row records its
  // review afresh, and a refusal records no brief, so one checkout serves every row and the brief after them.
  // High and critical stay the Human's under either kind of the stand-in: no setting moves that floor.
  for (const [name, { record = received(), findings = null, passed = true, args = ['--brief'] }, pattern] of [
    ['a high residual', { findings: [tableAccepted('R2-1', 'high')] }, /is a security finding|was high/u],
    ['a high residual, as a security finding', { findings: [tableAccepted('R2-1', 'high')], args: ['--security', '--brief'] }, /R2-1 was high at its peak/u],
    ['a critical residual', { findings: [tableAccepted('R2-1', 'critical')] }, /is a security finding|was critical/u],
    ['a critical residual, as a security finding', { findings: [tableAccepted('R2-1', 'critical')], args: ['--security', '--brief'] }, /R2-1 was critical at its peak/u],
    ['no pass of the review bot', { passed: false }, /never stands in for the review bot/u],
    // At the round cap, a finding left open that nothing accepted is the round cap stand-in's, which only full autonomy
    // backs: filing the residuals would leave the merge waiting, so no judge is spent (review round 1, the capped dead end).
    ['an open finding at the round cap beside the residual', { record: cappedWith([tableAccepted('R2-1', 'medium')], [finding('R2-2', 'low', { body: 'What is left.' })]) }, /the review stopped at the round cap with R2-2 listed open there, and only full autonomy's round cap stand-in clears a cap that holds an acceptance, so filing these residuals would not let the merge through/u],
    // A cap whose record lists no open finding, as when a required check failed in its last round, is open all the same.
    ['a round cap with no open finding on record', { record: cappedWith([tableAccepted('R2-1', 'medium')], []) }, /the review stopped at the round cap with no open finding on record, and only full autonomy's round cap stand-in clears a cap that holds an acceptance, so filing these residuals would not let the merge through/u],
  ]) {
    r.record(findings ? received(findings) : record);
    await assert.rejects(fileResiduals(t, off, args, { trail: passed ? passedTrail(r) : trailOf(r.text, { comments: [] }) }), pattern, name);
    assert.equal(readLocalState(r.project, 7).residualBriefs, undefined, `${name}: no brief recorded`);
  }
  r.record(received());
  const { out } = await fileResiduals(t, off, ['--brief'], { trail: passedTrail(r) });
  assert.equal(out.status, 'brief');
  assert.match(out.next, /dispatch one fresh `product-manager`/u, 'the judge is still one fresh product-manager');
  assert.ok(briefFor(readLocalState(r.project, 7), HEAD), 'the brief is reserved as under full autonomy');
});

// A review stopped at the round cap on `open`, with `accepted` accepted by the disposition table on the same head.
const cappedWith = (accepted, open) => (state) => {
  capped(open)(state);
  state.passes = { 'agent:code-reviewer': { head: HEAD, list: accepted.map((each) => ({ ...each })) } };
};

// Review round 3 of the capped dead end (R1-2, back a third time): under the team's auto-merge consent alone, the capped
// check is one predicate, capHolds, that fails closed on every capped state, since only full autonomy's cap stand-in
// clears a cap and the unattended waiver refuses an acceptance the Human holds. Each row spends no judge, and each fails
// without the fix: the two reopened ones were offered a brief, and the rest were refused with a sentence that named no cap.
test('with full autonomy off, every state of a review stopped at the round cap spends no judge', async (t) => {
  // process-proof: each capped row runs the writer against a real checkout's git, whose refusal must record no brief there
  const r = repo(t, team({ autonomy: { full: { allow: false } } }));
  const off = optIn(r, false);
  const accepted = tableAccepted('R2-1', 'medium');
  // A table acceptance a security twin marked since: the record opens it again and keeps its acceptance (findings.mjs holdUnacceptable).
  const marked = tableAccepted('R2-1', 'medium', { security: true });
  const unknown = (state) => {
    cappedWith([accepted], [finding('R2-2', 'low')])(state);
    delete state.rounds.at(-1).findings;
    state.outcome.cap = null;
  };
  const REFUSED = (listed, noun = 'residuals') => new RegExp(`the review stopped at the round cap with ${listed}, and only full autonomy's round cap stand-in clears a cap that holds an acceptance, so filing these ${noun} would not let the merge through, and full autonomy is off`, 'u');
  for (const [name, { record, args = ['--brief'], n }, pattern] of [
    ['a finding left open that nothing accepted', { record: cappedWith([accepted], [finding('R2-2', 'low', { body: 'What is left.' })]) }, REFUSED('R2-2 listed open there')],
    ['a table acceptance the cap lists open again', { record: cappedWith([accepted], [finding('R2-1', 'medium')]) }, REFUSED('R2-1 listed open there')],
    ['a table acceptance a security twin reopened', { record: cappedWith([marked], [finding('R2-1', 'medium', { security: true })]), args: ['--security', '--brief'] }, REFUSED('R2-1 listed open there', 'security findings')],
    ['a finding with no id listed open', { record: cappedWith([accepted], [{ title: 'no id', file: 'src/a.js', line: 3, severity: 'low' }]) }, REFUSED('a finding with no id listed open there')],
    ['an empty list at the cap', { record: cappedWith([accepted], []) }, REFUSED('no open finding on record')],
    ['a cap whose list is unknown', { record: unknown }, REFUSED('no open finding on record')],
  ].map((row, n) => [row[0], { ...row[1], n }, row[2]])) {
    // Each row a review of its own, by its first round's time, so a record with another pass list replaces the last.
    r.record((state) => {
      record(state);
      state.rounds[0].at = new Date(Date.parse(T0) - (n + 1) * 1000).toISOString();
    });
    await assert.rejects(fileResiduals(t, off, args, { trail: passedTrail(r) }), pattern, name);
    assert.equal(readLocalState(r.project, 7).residualBriefs, undefined, `${name}: no brief recorded`);
  }
  // The predicate itself, on the outcome alone: every status at the cap holds, and no other outcome does.
  const stateOf = (status, list = []) => ({ outcome: { status, head: HEAD, cap: { items: list } }, rounds: [] });
  for (const status of ['round_limit', 'extension_check', 'extension_ask']) assert.match(capHolds(stateOf(status), HEAD), /no open finding on record/u, status);
  assert.match(capHolds(stateOf('round_limit', [{ id: 'R2-1' }, { id: 'R2-1' }, {}]), HEAD), /with R2-1, a finding with no id listed open there/u);
  for (const status of ['received', 'none_needed', 'fix_required']) assert.equal(capHolds(stateOf(status), HEAD), null, status);
  assert.equal(capHolds(stateOf('round_limit'), 'f'.repeat(40)), null, 'another head');
  assert.equal(capHolds({}, HEAD), null, 'no outcome');
});
