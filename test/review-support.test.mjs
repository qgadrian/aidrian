import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { projectAt } from '../plugins/aidrian/lib/project.mjs';
import { completedRulingAnswers, completedRulingSupport, eligibleFlowResults } from '../plugins/aidrian/lib/review/evidence.mjs';
import { recordOverrule } from '../plugins/aidrian/lib/review/record.mjs';
import { recordPass } from './attest-fixture.mjs';
import { postedCopy } from '../plugins/aidrian/lib/review/publish.mjs';
import { emptyState, readLocalState, readRecord, recordFile, summaryBody, writeLocalState } from '../plugins/aidrian/lib/review/state.mjs';
import { clean, holdsAll, OPEN, repo } from './review-run-fixture.mjs';
import { withCountedSupport } from './review-support-fixture.mjs';

const HEAD = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const PAIR = { flow: 'pay', invariant: 'total' };
const attest = (project, pr, more = {}) => recordPass(project, { pr, repo: 'o/r', head: HEAD, pass: 'unrelated', reviewer: 'other', findings: 0, fixed: 0, ...more });
function localProject(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'aidrian-support-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, '.aidrian'));
  writeFileSync(path.join(root, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: 'state' } }));
  return projectAt(root);
}

test('completed flow support ignores out-of-flow reviewers and never preserves a missing receipt', (t) => {
  const project = localProject(t);
  for (const carry of [false, true]) {
    for (const missing of [false, true]) {
      const pr = 10 + Number(carry) * 2 + Number(missing);
      const state = withCountedSupport(emptyState(pr, 'o/r'), HEAD, true);
      if (carry) {
        state.disputes.items[0].carried_from = OLD;
        state.overrulings[0].head = OLD;
        delete state.disputes.items[0].answers;
      }
      if (missing) delete state.disputes.items[0].support;
      writeLocalState(project, state);
      attest(project, pr, missing ? {} : { pass: 'backer', reviewer: 'backer', verdictsText: '[]' });
      assert.equal(readLocalState(project, pr).outcome.status, 'incomplete', `${carry}/${missing}`);
    }
  }
});

test('private support adoption requires available citations and never fills missing provenance', (t) => {
  const project = localProject(t);
  for (const [index, mode] of ['missing citation', 'restored citation', 'missing receipt', 'complete'].entries()) {
    const pr = 20 + index;
    const state = withCountedSupport(emptyState(pr, 'o/r'), HEAD);
    if (mode !== 'missing citation') writeLocalState(project, state);
    const remote = { ...structuredClone(state), revision: 100 };
    if (mode === 'missing receipt') delete remote.disputes.items[0].support;
    const checker = { allows: (text) => mode === 'complete' || text !== 'src/app.js:1' };
    const comments = [{ id: 1, author_association: 'MEMBER', body: summaryBody(remote, null, 'received', { ...OPEN, checker }) }];
    const read = readRecord(project, pr, comments, 'o/r', OPEN.reading).state;
    assert.equal(read.revision, 100, 'the posted private copy was selected');
    if (mode === 'missing citation') assert.equal(read.passes.backer.evidenceWithheld, true);
    if (mode === 'restored citation') assert.equal(read.passes.backer.verdicts[0].evidence, 'src/app.js:1');
    if (mode === 'missing receipt') assert.equal(read.disputes.items[0].support, undefined);
    attest(project, pr, { remote: comments, reading: OPEN.reading });
    assert.equal(readLocalState(project, pr).outcome.status, ['restored citation', 'complete'].includes(mode) ? 'received' : 'incomplete', mode);
  }
});

test('private support projection is atomic at every nested field and public copies omit it', () => {
  const state = withCountedSupport(emptyState(30, 'o/r'), HEAD);
  const receipt = state.disputes.items[0].support;
  receipt.inputs.push({ pass: 'extra-pass', reviewer: 'extra-reviewer', head: OLD });
  receipt.backers.push({ pass: 'extra-pass', verdict: 'not_affected' });
  receipt.extension = { confidential: 'hidden-value', members: ['cut-member', 'keep-member'] };
  for (const word of ['critic', 'backer', 'extra-pass', 'extra-reviewer', OLD, 'holds', 'not_affected', 'hidden-value', 'confidential', 'cut-member']) {
    const copy = postedCopy(state, { ...OPEN, checker: { allows: (text) => text !== word } }).copy;
    assert.equal(copy.disputes.items[0].support, undefined, word);
  }
  assert.deepEqual(postedCopy(state, OPEN).copy.disputes.items[0].support, receipt);
  const publicCopy = postedCopy(state, { reading: { visibility: 'PUBLIC', inside: true }, checker: OPEN.checker }).copy;
  assert.equal(publicCopy.disputes.items[0].support, undefined);
  assert.doesNotMatch(JSON.stringify(publicCopy), /extra-pass|extra-reviewer|hidden-value/u);
});

test('completed support rejects malformed receipts, unavailable inputs and lost second tuples', () => {
  const cases = [
    ['missing', (s) => { delete s.disputes.items[0].support; }],
    ['empty inputs', (_s, p) => { p.inputs = []; }],
    ['empty backers', (_s, p) => { p.backers = []; }],
    ['unknown version', (_s, p) => { p.version = 2; }],
    ['string version', (_s, p) => { p.version = '1'; }],
    ['null input', (_s, p) => { p.inputs[0] = null; }],
    ['empty reviewer', (_s, p) => { p.inputs[0].reviewer = ''; }],
    ['short head', (_s, p) => { p.inputs[0].head = HEAD.slice(0, 7); }],
    ['wrong effective head', (_s, p) => { p.inputs[0].head = OLD; }],
    ['duplicate input', (_s, p) => { p.inputs.push(p.inputs[0]); }],
    ['duplicate backer', (_s, p) => { p.backers.push(p.backers[0]); }],
    ['missing reference', (_s, p) => { p.backers[0].pass = 'missing'; }],
    ['invalid verdict', (_s, p) => { p.backers[0].verdict = 'violated'; }],
    ['missing input', (s) => { delete s.passes.critic; }],
    ['evidence withheld', (s) => { s.passes.backer.evidenceWithheld = true; }],
    ['notes withheld', (s) => { s.passes.backer.notesWithheld = true; }],
    ['empty evidence', (s) => { s.passes.backer.verdicts[0].evidence = ''; }],
    ['no expected verdict', (s) => { s.passes.backer.verdicts = []; }],
    ['nonindependent', (_s, p) => { p.inputs[1].reviewer = 'critic'; }],
  ];
  for (const [label, change] of cases) {
    const state = withCountedSupport(emptyState(40, 'o/r'), HEAD);
    change(state, state.disputes.items[0].support);
    assert.equal(completedRulingAnswers(state, { head: HEAD, ...PAIR }, completedRulingSupport(state)), false, label);
  }
  const state = withCountedSupport(emptyState(40, 'o/r'), HEAD);
  state.passes.backer.verdicts.push({ ...state.passes.backer.verdicts[0], evidence: 'src/app.js:2' });
  const baseline = completedRulingSupport(state);
  const stands = () => completedRulingAnswers(state, { head: HEAD, ...PAIR }, baseline);
  assert.equal(stands(), true);
  assert.equal(completedRulingAnswers(state, { head: HEAD, ...PAIR }, new Map()), false, 'no baseline entry is not permission');
  state.passes.backer.recording = 'fresh-support';
  state.passes.backer.verdicts[1].reason = 'new explanation';
  assert.equal(stands(), true, 'support recording ids and prose are not evidence tuples');
  state.passes.backer.verdicts[1].evidence = 'src/app.js:3';
  assert.equal(stands(), false, 'the second matching tuple is mandatory too');
  state.passes.backer.verdicts[1].evidence = 'src/app.js:2';
  state.passes.backer.verdicts[0].evidence = '';
  assert.equal(stands(), false, 'one nonempty matching tuple cannot mask another missing one');
  const multiple = withCountedSupport(emptyState(41, 'o/r'), HEAD);
  multiple.passes.second = structuredClone(multiple.passes.backer);
  multiple.disputes.items[0].support.inputs.push({ pass: 'second', reviewer: 'second', head: HEAD });
  multiple.disputes.items[0].support.backers.push({ pass: 'second', verdict: 'holds' });
  const both = completedRulingSupport(multiple);
  multiple.passes.second.verdicts = [];
  assert.equal(completedRulingAnswers(multiple, { head: HEAD, ...PAIR }, both), false, 'every expected backer is mandatory');
});

test('shared eligible flow rows use assignments and resolver availability, not reported verdict text', () => {
  const passes = [
    { id: 'outside', reviewer: 'same', flows: ['other'] },
    ...['available', 'missing', 'wrong-files', 'old-unreusable', 'evidence-withheld', 'notes-withheld'].map((id) => ({ id, reviewer: 'same', flows: ['pay'] })),
  ];
  const asked = [];
  const reused = { head: OLD, verdicts: [] };
  const rows = eligibleFlowResults(passes, 'pay', (pass) => {
    asked.push(pass.id);
    return pass.id === 'available' ? reused : null;
  });
  assert.deepEqual(asked, passes.slice(1).map((p) => p.id), 'the out-of-flow reviewer is never resolved');
  assert.deepEqual(rows, [{ pass: passes[1], result: reused }], 'the live resolver alone decides reuse and availability');
});

test('a real multi-flow completion preserves eligible support and reopens its withdrawal on own head and carry', async (t) => {
  const flows = Object.fromEntries(['a', 'b', 'c', 'd'].map((id) => [id, { files: [`src/${id}/**`], require: ['agent:code-reviewer', ...(id === 'a' ? ['agent:security-engineer'] : [])] }]));
  // process-proof: the actual plan groups an agent's four flows into distinct passes and resolves carried results from history.
  const r = repo(t, { baseConfig: { version: 1, github: { maxReviewRounds: 5 }, review: { flows } },
    change: (write) => { for (const id of Object.keys(flows)) write(`src/${id}/a.js`, '1\n'); } });
  const first = await r.step({ exec: clean });
  const backer = first.dispatch.find((p) => p.agent === 'code-reviewer' && p.flows.some((f) => f.id === 'a'));
  const outside = first.dispatch.find((p) => p.agent === 'code-reviewer' && !p.flows.some((f) => f.id === 'a'));
  assert.ok(backer && outside, 'actual plan separates these flow assignments');
  const violation = { flow: 'a', invariant: 'unspecified', verdict: 'violated', evidence: 'src/a/a.js:1', reason: 'unsafe' };
  for (const pass of first.dispatch) {
    const verdicts = pass.agent === 'security-engineer' ? [violation] : JSON.parse(holdsAll(pass, 'src/a/a.js:1'));
    if (pass === outside) verdicts.push(violation);
    recordPass(r.project, { pr: 7, repo: 'o/r', pass: pass.pass, head: first.head, reviewer: pass.agent, findings: 0, fixed: 0, verdictsText: JSON.stringify(verdicts) });
  }
  assert.equal((await r.step({ exec: clean })).status, 'fix_required');
  recordOverrule(r.project, { pr: 7, repo: 'o/r', flow: 'a', invariant: 'unspecified', head: first.head, by: 'Tester', reason: 'caller checks' });
  assert.equal((await r.step({ exec: clean })).status, 'received');
  const own = readLocalState(r.project, 7);
  const file = recordFile(r.project, 7, 'o/r');
  const legacy = structuredClone(own);
  delete legacy.disputes.items[0].support;
  delete legacy.overrulings[0].answers;
  legacy.revision += 10;
  r.comments.length = 0;
  writeFileSync(file, JSON.stringify(legacy));
  recordPass(r.project, { pr: 7, repo: 'o/r', head: first.head, pass: 'unrelated', reviewer: 'other', findings: 0, fixed: 0 });
  assert.equal(readLocalState(r.project, 7).outcome.status, 'incomplete', 'an old own-head completion has no provenance exception');
  assert.equal((await r.step({ exec: clean })).status, 'received', 'a fresh step may apply live own-head legacy semantics');
  assert.equal(readLocalState(r.project, 7).disputes.items[0].support.version, 1, 'that step writes new provenance');
  r.comments.length = 0;
  writeFileSync(file, JSON.stringify(own));
  r.write('src/app.js', 'export const app = 2;\n');
  r.commit();
  assert.equal((await r.step({ exec: clean })).status, 'received');
  const carried = readLocalState(r.project, 7);
  for (const [name, complete] of [['own', own], ['carry', carried]]) {
    await t.test(name, () => {
      writeFileSync(file, JSON.stringify(complete));
      const result = complete.passes[backer.pass];
      recordPass(r.project, { pr: 7, repo: 'o/r', pass: backer.pass, head: result.head, reviewer: backer.agent, findings: 0, fixed: 0, verdictsText: JSON.stringify(result.verdicts) });
      assert.equal(readLocalState(r.project, 7).outcome.status, 'received', 'identical backing remains valid despite the out-of-flow violation');
      recordPass(r.project, { pr: 7, repo: 'o/r', pass: backer.pass, head: result.head, reviewer: backer.agent, findings: 0, fixed: 0, verdictsText: '[]' });
      assert.equal(readLocalState(r.project, 7).outcome.status, 'incomplete', 'the out-of-flow violation cannot erase the baseline before withdrawal');
    });
  }
  for (const cause of ['missing', 'wrong-files', 'old-unreusable', 'evidenceWithheld', 'notesWithheld']) {
    const state = structuredClone(carried);
    if (cause === 'missing') delete state.passes[backer.pass];
    else if (cause === 'wrong-files') state.passes[backer.pass].files = ['unreviewed.js'];
    else if (cause === 'old-unreusable') state.passes[backer.pass].head = first.base;
    else state.passes[backer.pass][cause] = true;
    r.comments.length = 0;
    writeFileSync(file, JSON.stringify(state));
    const retry = await r.step({ exec: clean });
    assert.ok(retry.dispatch?.some((p) => p.pass === backer.pass), `${cause}: actual resultFor excludes the result`);
    const saved = readLocalState(r.project, 7);
    assert.equal(completedRulingAnswers(saved, { head: carried.outcome.head, flow: 'a', invariant: 'unspecified' }, completedRulingSupport(saved)), false, 'a pending step cannot establish a completed receipt');
  }
});
