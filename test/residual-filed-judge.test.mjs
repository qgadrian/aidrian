import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

// Full autonomy's residual stand-in (lib/review/residual-filed.mjs): what binds the judge's verdict. The verdict is the
// judge's own final report, by its hash on the stop row; one brief per head, held in the review record; the decision
// records the project treats as such, read from the base commit; and what a subagent, a ledger, or a concurrent save of
// the record cannot do to it. residual-filed.test.mjs tests the writer's main path, residual-filed-guard.test.mjs the merge.

import { logPath } from '../plugins/aidrian/lib/dispatch-log.mjs';
import { reportHash, stopRow } from '../plugins/aidrian/lib/dispatch-rows.mjs';
import { appendToRun, LEDGER_CAP, runFolder } from '../plugins/aidrian/lib/project-run.mjs';
import { keepHuman } from '../plugins/aidrian/lib/review/record-merge.mjs';
import { baseDecisions, decisionChanges, decisionEntries, judgeEvidence, RESIDUAL_FILED } from '../plugins/aidrian/lib/review/residual-filed.mjs';
import { ROUND_CAP_FILED, substitutedRow } from '../plugins/aidrian/lib/review/round-cap-filed.mjs';
import { readLocalState, takeRecorded } from '../plugins/aidrian/lib/review/state.mjs';
import { check as findingsFiled, REASON, RESIDUAL_REASON } from '../plugins/aidrian/lib/rules/findings-filed.mjs';
import { HEAD, repo, trailOf } from './merge-trust-fixture.mjs';
import { runFixture } from './project-start-fixture.mjs';
import { BASE_OID, fileResiduals, FILES, gitReads, IDS, JUDGE, received, SESSION, sha256 } from './residual-filed-fixture.mjs';
import { optIn, passedTrail, team } from './round-cap-filed-fixture.mjs';

test('the stop row records the hash of a subagent`s final report only on a stop that ended its work, never the report', (t) => {
  const r = repo(t, team());
  const report = '{"head":"x"}\r\n';
  const input = { session_id: SESSION, agent_id: JUDGE, agent_type: 'aidrian:product-manager', last_assistant_message: report, stop_hook_active: false };
  const ended = stopRow(input, r.project);
  assert.equal(ended.output_sha256, sha256('{"head":"x"}'));
  assert.equal(ended.output_sha256, reportHash('  {"head":"x"}\n'), 'the copy its dispatcher writes to a file hashes alike');
  assert.doesNotMatch(JSON.stringify(ended), /"head":"x"/u);
  assert.equal(stopRow(input, r.project, { sentBackFor: ['evidence'] }).output_sha256, null, 'a stop the hook sent back');
  assert.equal(stopRow(input, r.project, { children: [{ id: 'b1' }] }).output_sha256, null, 'a stop with a task of its own still running');
  assert.equal(stopRow({ ...input, last_assistant_message: 'Wrote /nowhere/at/all.json.' }, r.project).output_sha256, null, 'a stop whose report names a file that does not exist');
  // The report of the agent's last handback call, as its dispatcher receives it, is the one hashed.
  const transcript = path.join(r.root, 'agent-j1.jsonl');
  const handback = { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'h1', name: 'SubagentHandback', input: { message: '{"head":"y"}' } }] } };
  writeFileSync(transcript, `${JSON.stringify(handback)}\n`);
  assert.equal(stopRow({ ...input, agent_transcript_path: transcript, last_assistant_message: '' }, r.project).output_sha256, sha256('{"head":"y"}'));
});

test('a head takes one brief, ever: the review record refuses a second after the dispatch log is gone, and a log that lost rows proves no judge', async (t) => {
  const r = repo(t, team());
  r.record(received());
  const project = optIn(r, true);
  const { out } = await fileResiduals(t, project, ['--brief'], { trail: passedTrail(r) });
  // The log rotated twice since: the dispatch of the head's brief, if any, is gone, and the record still refuses.
  rmSync(logPath(project), { force: true });
  await assert.rejects(fileResiduals(t, project, ['--brief'], { trail: passedTrail(r) }), /the judge's brief of head abcdef1 was issued already/u);
  // Rotation that dropped rows written since the brief, or a row the log cannot read, leaves one judge per head unproven.
  const brief = out.brief;
  const dispatch = { event: 'dispatch', ts: '2026-11-18T09:14:00.000Z', session_id: SESSION, dispatcher: 'main', agent_id: JUDGE, agent_type: 'aidrian:product-manager', background: true, prompt_sha256: sha256(brief), brief_mark: brief.split('\n')[0].slice(19, -4) };
  const stop = { event: 'stop', ts: '2026-11-18T09:15:00.000Z', session_id: SESSION, agent_id: JUDGE, sent_back: false, output_sha256: 'a'.repeat(64) };
  const evidence = (log) => judgeEvidence({ log, mark: dispatch.brief_mark, brief, issued: '2026-11-18T09:10:00.000Z', until: Date.parse('2026-11-18T10:00:00Z'), judge: JUDGE, session: SESSION, dispatcher: 'main' });
  assert.deepEqual(evidence({ rows: [dispatch, stop], skipped: 0 }), { hash: 'a'.repeat(64) });
  assert.match(evidence({ rows: [dispatch, stop], skipped: 1 }).problem, /holds 1 row it cannot read/u);
  const rotated = { event: 'rotate', ts: '2026-11-18T09:12:00.000Z', session_id: null, dropped: true };
  assert.match(evidence({ rows: [rotated, dispatch, stop], skipped: 0 }).problem, /rotated out rows written since the judge's brief was issued/u);
  assert.deepEqual(evidence({ rows: [{ ...rotated, ts: '2026-11-18T09:00:00.000Z' }, dispatch, stop], skipped: 0 }), { hash: 'a'.repeat(64) }, 'a rotation older than the brief kept every row since');
});

test('decision records: every file with a marker, the ADR folder, and each escalateDocs entry in any spelling, under the project`s folder', (t) => {
  const r = repo(t, team());
  const policies = { policy: { decisions: { escalateDocs: ['./Docs/Pricing.md#refunds'] } }, basePolicy: { decisions: { escalateDocs: ['docs//legal/'] } } };
  const entries = decisionEntries(r.project, policies);
  assert.ok(entries.includes('docs/adr') && entries.includes('./Docs/Pricing.md#refunds') && entries.includes('docs//legal/'), entries.join(', '));
  const marked = new Set(['docs/product/refunds.md']);
  assert.deepEqual(decisionChanges([
    'app/docs/pricing.md', 'app/DOCS/Legal/terms.md', 'app/docs/adr/0002.md', 'app/docs/product/refunds.md', { path: 'app/docs/product/Refunds.md' }, 'app/src/x.js', 'docs/pricing.md', 'app/docs/pricing.md.bak',
  ], { prefix: 'app', entries, marked }), ['app/docs/pricing.md', 'app/DOCS/Legal/terms.md', 'app/docs/adr/0002.md', 'app/docs/product/refunds.md', 'app/docs/product/Refunds.md']);
  // The base commit's records and their digest: a doc that changes, or an entry the settings add, changes it.
  const read = baseDecisions(gitReads(), BASE_OID, entries);
  assert.deepEqual(read.docs.map((doc) => doc.path), ['docs/adr/0001-money.md', 'docs/product/refunds.md']);
  assert.notEqual(baseDecisions(gitReads({ files: { ...FILES, 'docs/product/refunds.md': `${FILES['docs/product/refunds.md']}Or 30.\n` } }), BASE_OID, entries).digest, read.digest);
  assert.notEqual(baseDecisions(gitReads(), BASE_OID, [...entries, 'src']).digest, read.digest);
});

test('a pull request that changes a decision record the project marks, or adds a marker, goes to the Human', async (t) => {
  const r = repo(t, team());
  const changes = (file, changeType = 'MODIFIED') => trailOf(r.text, { files: [{ path: file, changeType }], filesTotal: 1 });
  const withNew = { ...FILES, 'docs/product/new.md': '<!-- aidrian:decision id=new status=unconfirmed class=pricing domain=product date=2026-11-01 -->\nNew.\n' };
  for (const [name, trail, reads, pattern] of [
    ['a doc with a marker no folder names', changes('docs/product/refunds.md'), gitReads(), /changes "docs\/product\/refunds.md", a decision record/u],
    ['a doc with a marker removed', changes('docs/product/refunds.md', 'DELETED'), gitReads(), /changes "docs\/product\/refunds.md"/u],
    ['a marker the head adds', changes('docs/product/new.md', 'ADDED'), gitReads({ at: { [HEAD]: withNew } }), /changes "docs\/product\/new.md"/u],
  ]) {
    r.record(received());
    await assert.rejects(fileResiduals(t, optIn(r, true), ['--brief'], { trail, reads }), pattern, name);
    assert.equal(readLocalState(r.project, 7).residualBriefs, undefined, `${name}: no brief recorded`);
  }
});

test('a subagent never runs either filing command through a program that runs its words', (t) => {
  const r = repo(t, team());
  for (const [command, reason] of [
    ['echo 7 | xargs aidrian pr file-residuals --brief', RESIDUAL_REASON],
    ['echo 9 | xargs -I N aidrian pr file-residuals 7 --issue N --judge j --verdict-file v', RESIDUAL_REASON],
    ['find . -name x -exec aidrian pr file-residuals 7 --brief \\;', RESIDUAL_REASON],
    ['npx aidrian pr file-residuals 7 --brief', RESIDUAL_REASON],
    ['echo 7 | xargs aidrian pr file-findings --issue 9', REASON],
    ['echo file-findings | xargs aidrian pr', REASON],
  ]) {
    assert.equal(findingsFiled(command, { cwd: r.dir, input: { agent_id: 'agent-1' } }), reason, command);
    assert.equal(findingsFiled(command, { cwd: r.dir, input: {} }), null, `${command}: the main session runs it`);
  }
  assert.equal(findingsFiled('echo 7 | xargs aidrian pr checks', { cwd: r.dir, input: { agent_id: 'agent-1' } }), null);
});

test('the residual and round cap rows are written together under the ledger`s lock: a ledger with room for one writes neither', (t) => {
  const fx = runFixture(t);
  const file = path.join(runFolder(fx.state, 'launch'), 'ledger.jsonl');
  const residual = { kind: RESIDUAL_FILED, head: HEAD, issue: 'acme/notes#9', findings: IDS, limit: 3 };
  const cap = { kind: ROUND_CAP_FILED, head: HEAD, issue: 'acme/notes#10', findings: ['R3-1'] };
  const row = { event: 'substituted', kind: RESIDUAL_FILED, pr: 7, head: HEAD, issue: 'acme/notes#9', findings: IDS, at: new Date().toISOString() };
  const pad = (bytes) => ({ event: 'note', at: new Date().toISOString(), pad: 'x'.repeat(bytes) });
  const lineOf = (each) => Buffer.byteLength(`${JSON.stringify(each)}\n`);
  appendToRun(fx.state, 'launch', () => ({ rows: [pad(LEDGER_CAP - statSync(file).size - lineOf(pad(0)) - lineOf(row) - 20)] }));
  assert.match(substitutedRow({ home: fx.project, run: 'launch', pr: 7, head: HEAD, substitutes: [residual, cap] }) ?? '', /would pass 8388608 bytes/u);
  assert.deepEqual(fx.rows().filter((each) => each.event === 'substituted'), [], 'no row, so no residual budget spent');
});

test('a review save from a copy read before the stand-in was recorded keeps the stand-in and the brief, in either order', () => {
  const entry = { kind: RESIDUAL_FILED, head: HEAD, findings: IDS, at: '2026-11-18T09:30:00.000Z' };
  const briefed = { head: HEAD, brief: 'a'.repeat(64), at: '2026-11-18T09:10:00.000Z' };
  const read = { revision: 1, updatedAt: '2026-11-18T09:00:00.000Z', rounds: [] };
  // The review step's copy, read before the writer recorded, saved after it.
  const older = { revision: 1, updatedAt: '2026-11-18T09:00:00.000Z', rounds: [], passes: {} };
  const disk = { revision: 2, updatedAt: '2026-11-18T09:31:00.000Z', rounds: [], passes: {}, substitutes: [entry], residualBriefs: [briefed] };
  takeRecorded(older, disk, { read });
  assert.deepEqual([older.substitutes, older.residualBriefs, older.revision], [[entry], [briefed], 2]);
  // The writer's copy saved last over a step's: nothing of its own is lost either.
  const writer = { revision: 2, rounds: [], substitutes: [entry], residualBriefs: [briefed] };
  keepHuman(writer, { revision: 3, rounds: [], substitutes: [], residualBriefs: [] }, { lineage: true });
  assert.deepEqual([writer.substitutes, writer.residualBriefs], [[entry], [briefed]]);
});
