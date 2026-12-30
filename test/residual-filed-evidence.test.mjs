import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

// Full autonomy's residual stand-in (lib/review/residual-filed.mjs), through its command: a head takes one judge, whose
// refusal is final whatever the dispatch log later holds, and one session issues its brief, dispatches it from its main
// thread, and records its answer. No brief is issued that could never be filed. residual-filed.test.mjs holds judgeEvidence's cases over a log alone.

import { logPath } from '../plugins/aidrian/lib/dispatch-log.mjs';
import { JUDGED_FOLDER } from '../plugins/aidrian/lib/review/judged-store.mjs';
import { gitDecisionReads } from '../plugins/aidrian/lib/review/residual-filed.mjs';
import { readLocalState, takeRecorded } from '../plugins/aidrian/lib/review/state.mjs';
import { HEAD, repo } from './merge-trust-fixture.mjs';
import { acceptAll, answerGitOnce, ENV, fileResiduals, gitReads, judged, JUDGE, received, refuseAll, standIn } from './residual-filed-fixture.mjs';
import { optIn, passedTrail, team } from './round-cap-filed-fixture.mjs';

answerGitOnce();

// Through the command: the brief issued, the judge run, and the recording run, which `lose` may take the log from first.
async function judgedOnce(t, { report = acceptAll, given = report, lose = () => {}, input = {}, env } = {}) {
  const r = repo(t, team());
  r.record(received());
  const project = optIn(r, true);
  const trail = passedTrail(r);
  const { out } = await fileResiduals(t, project, ['--brief'], { trail });
  judged(project, { brief: out.brief, report: report(out.brief), input });
  const file = path.join(r.root, 'verdict.json');
  const write = (text) => writeFileSync(file, text);
  write(given(out.brief));
  lose(logPath(project));
  const issue = (over = {}) => fileResiduals(t, project, ['--issue', '9', '--judge', JUDGE, '--verdict-file', file], { trail, ...(env ? { env } : {}), ...over });
  return { r, project, trail, brief: out.brief, write, issue, state: () => readLocalState(r.project, 7) };
}

test('a head takes one brief, ever: the review record refuses a second after the dispatch log is gone, and a log without the brief`s row proves no judge', async (t) => {
  const { project, trail, issue, state } = await judgedOnce(t, { lose: (log) => rmSync(log, { force: true }) });
  await assert.rejects(fileResiduals(t, project, ['--brief'], { trail }), /the judge's brief of head abcdef1 was issued already/u);
  await assert.rejects(issue(), /does not hold the row the judge's brief was issued with/u);
  assert.equal(state().substitutes, undefined);
});

test('a recorded refusal is final for the head: with the log lost, and a second judge`s acceptance of the original brief logged, --issue still refuses', async (t) => {
  const { project, brief, write, issue, state } = await judgedOnce(t, { report: refuseAll });
  await assert.rejects(issue(), /the judge refused finding R2-1: a head takes one judge only, and its refusal is final/u);
  assert.deepEqual(state().residualVerdicts.map((each) => [each.head, each.judge, each.refused]), [[HEAD, JUDGE, 'the judge refused finding R2-1']]);
  // Every row that shows the refusal dropped, the brief's own kept, and the same brief judged again.
  const log = logPath(project);
  writeFileSync(log, `${readFileSync(log, 'utf8').split('\n').find((line) => line.includes('"judge_brief"'))}\n`);
  judged(project, { brief, report: acceptAll(brief) });
  write(acceptAll(brief));
  await assert.rejects(issue(), /the judge refused finding R2-1, as recorded at .*its refusal is final/u);
  assert.equal(state().substitutes, undefined, 'nothing recorded');
  // The record keeps the refusal through a save of a copy read before it.
  const older = { revision: 1, updatedAt: '2026-11-18T09:00:00.000Z', rounds: [], passes: {} };
  takeRecorded(older, { ...state(), revision: 9, updatedAt: '2026-11-18T09:31:00.000Z' }, { read: { revision: 1, updatedAt: older.updatedAt, rounds: [] } });
  assert.deepEqual(older.residualVerdicts, state().residualVerdicts);
});

test('a product-manager that worked before the brief is no judge, whether its brief came by a dispatch or by a message', async (t) => {
  const r = repo(t, team());
  const trail = passedTrail(r);
  const file = path.join(r.root, 'verdict.json');
  for (const [name, keep, pattern] of [
    ['a dispatch the log does not call a resume', () => true, /not known to be a fresh agent/u],
    ['a message, which writes no dispatch row', (line) => !/"event":"dispatch".*"residual-judge /u.test(line), /holds no dispatch of a judge/u],
  ]) {
    r.record(received());
    const project = optIn(r, true);
    // Each case is a head no one judged yet: no row, and no one-time mark of the case before it.
    rmSync(logPath(project), { force: true });
    rmSync(path.join(path.dirname(logPath(project)), JUDGED_FOLDER), { recursive: true, force: true });
    judged(project, { brief: 'Read the product docs.', report: 'Read.' });
    const { out } = await fileResiduals(t, project, ['--brief'], { trail });
    judged(project, { brief: out.brief, report: acceptAll(out.brief) });
    writeFileSync(logPath(project), readFileSync(logPath(project), 'utf8').split('\n').filter(keep).join('\n'));
    writeFileSync(file, acceptAll(out.brief));
    await assert.rejects(fileResiduals(t, project, ['--issue', '9', '--judge', JUDGE, '--verdict-file', file], { trail }), pattern, name);
    assert.equal(readLocalState(r.project, 7).substitutes, undefined, name);
  }
});

test('a decision folder`s binary file is copied byte for byte from a real git tree, so the judge`s verdict over it is filed', async (t) => {
  const r = repo(t, team());
  r.record(received());
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0xfe, 0xc3, 0x28]);
  mkdirSync(path.join(r.dir, 'docs/adr'), { recursive: true });
  writeFileSync(path.join(r.dir, 'docs/adr/flow.png'), png);
  r.git('add', 'docs/adr/flow.png');
  r.git('-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'docs');
  // The test's base and head commits read as the one just made.
  const commit = r.git('rev-parse', 'HEAD');
  const git = gitDecisionReads(r.project, '');
  const reads = { tree: () => git.tree(commit), mentions: () => git.mentions(commit), show: (rev, file) => git.show(commit, file) };
  const { folder, filed } = await standIn(t, r, optIn(r, true), passedTrail(r), { reads });
  assert.deepEqual(readFileSync(path.join(folder, 'docs/adr/flow.png')), png);
  assert.equal(filed.out.status, 'recorded');
});

test('a brief that could never be filed is not issued, and the head keeps its one: a copy this disk cannot hold, or a log with a row it cannot read', async (t) => {
  const r = repo(t, team());
  r.record(received());
  const project = optIn(r, true);
  const trail = passedTrail(r);
  // Two names of one file: as a disk that ignores case leaves one for names that differ in case alone.
  const plain = gitReads();
  const twice = { ...plain, tree: (rev) => [...plain.tree(rev), ...plain.tree(rev).filter((each) => each.path.startsWith('docs/adr/'))] };
  await assert.rejects(fileResiduals(t, project, ['--brief'], { trail, reads: twice }), /for the judge holds other files than the base commit's/u);
  await assert.rejects(fileResiduals(t, project, ['--brief'], { trail, reads: { ...plain, show: (rev, file) => Buffer.concat([plain.show(rev, file), Buffer.from('\n')]) } }), /for the judge is not the base commit's/u);
  mkdirSync(path.dirname(logPath(project)), { recursive: true });
  writeFileSync(logPath(project), '{"event":"stop"\n');
  await assert.rejects(fileResiduals(t, project, ['--brief'], { trail }), /holds 1 row it cannot read/u);
  assert.equal(readLocalState(r.project, 7).residualBriefs, undefined, 'nothing reserved');
  rmSync(logPath(project));
  assert.equal((await fileResiduals(t, project, ['--brief'], { trail })).out.status, 'brief');
});

// judgeEvidence joins the row by `event`, `brief_mark` and `prompt_sha256` and counts no keys, so the field the writers
// now stamp is additive for the floor: it proves the same judge over a row that carries it and over one that does not.
test('the command stamps main_thread on the brief`s row, and the residual floor reads it not at all', async (t) => {
  for (const [name, strip] of [['as the command wrote it', false], ['with no such field, as a row of an older plugin has none', true]]) {
    const { project, issue, state } = await judgedOnce(t);
    const log = logPath(project);
    const lines = readFileSync(log, 'utf8').split('\n').filter(Boolean);
    const at = lines.findIndex((line) => line.includes('"judge_brief"'));
    const { main_thread: stamped, ...rest } = JSON.parse(lines[at]);
    assert.equal(stamped, true, `${name}: the command stamped the field`);
    if (strip) writeFileSync(log, `${lines.with(at, JSON.stringify(rest)).join('\n')}\n`);
    assert.equal((await issue()).code, 0, name);
    assert.deepEqual(state().substitutes.map((each) => each.head), [HEAD], name);
  }
});

test('an answer that is not the judge`s is recorded as its attempt, so no other judge`s report may follow, and the judge`s own still may', async (t) => {
  const { project, brief, write, issue, state } = await judgedOnce(t, { given: () => '{"mine":true}' });
  await assert.rejects(issue(), /the verdict given is not the final report the judge returned/u);
  assert.deepEqual(state().residualVerdicts.map((each) => [each.judge, 'refused' in each]), [[JUDGE, false]]);
  const log = logPath(project);
  const whole = readFileSync(log, 'utf8');
  writeFileSync(log, `${whole.split('\n').find((line) => line.includes('"judge_brief"'))}\n`);
  const second = acceptAll(brief).replace('no decision says otherwise', 'a second look');
  judged(project, { brief, report: second });
  write(second);
  await assert.rejects(issue(), /another judge's report is recorded for head abcdef1/u);
  writeFileSync(log, whole);
  write(acceptAll(brief));
  assert.equal((await issue()).code, 0);
});

test('one session issues the brief, dispatches the judge from its main thread, and records its verdict', async (t) => {
  // A subagent of the main session's own configured type dispatched it: the payload's agent id tells, never the type.
  const nested = await judgedOnce(t, { input: { agent_id: 'sub-1', agent_type: 'lead' }, env: { ...ENV, CLAUDE_CODE_AGENT: 'lead' } });
  await assert.rejects(nested.issue(), /the judge was dispatched by a subagent/u);
  const other = await judgedOnce(t);
  await assert.rejects(other.issue({ env: { ...ENV, CLAUDE_CODE_SESSION_ID: 'sess-2' } }), /was issued by another session/u);
  await assert.rejects(other.issue({ env: { CLAUDECODE: '1' } }), /gives no session id/u);
  assert.equal(other.state().substitutes, undefined);
});
