import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

// Full autonomy's residual stand-in (lib/review/residual-filed.mjs), through its command: a head takes one judge, whose
// refusal is final whatever the dispatch log later holds, and one session issues its brief, dispatches it from its main
// thread, and records its answer. residual-filed.test.mjs holds judgeEvidence's cases over a log alone.

import { logPath } from '../plugins/aidrian/lib/dispatch-log.mjs';
import { readLocalState, takeRecorded } from '../plugins/aidrian/lib/review/state.mjs';
import { HEAD, repo } from './merge-trust-fixture.mjs';
import { acceptAll, answerGitOnce, ENV, fileResiduals, judged, JUDGE, received, refuseAll } from './residual-filed-fixture.mjs';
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
