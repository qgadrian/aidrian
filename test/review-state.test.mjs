import '../scripts/test-state.mjs';
import { withCountedSupport } from './review-support-fixture.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs, { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { homedir, hostname, tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { acceptanceProblem, reviewProblem } from '../plugins/aidrian/lib/pr-auto-merge.mjs';
import { configFromText } from '../plugins/aidrian/lib/config.mjs';
import { checkReview, reviewSettings } from '../plugins/aidrian/lib/review/config.mjs';
import { plannedSettings } from '../plugins/aidrian/lib/review/run.mjs';
import { bodyAccepts, restartHolds } from '../plugins/aidrian/lib/review/settled.mjs';
import { captureDir, readManifest } from '../plugins/aidrian/lib/review/visual.mjs';
import { projectAt } from '../plugins/aidrian/lib/project.mjs';
import { splitPasses } from '../plugins/aidrian/lib/review/split.mjs';
import { recordFindings } from '../plugins/aidrian/lib/review/findings.mjs';
import { escapeLines, gitPaths, JUDGE_RULING, postedCopy, textChecker, untextedBlocking } from '../plugins/aidrian/lib/review/publish.mjs';
import { recordAccept, recordOverrule, recordPass, recordSignoff, recordStageSignoff } from '../plugins/aidrian/lib/review/record.mjs';
import { readHumanSignoffs, recordHumanSignoff, signoffCompanion, signoffFile } from '../plugins/aidrian/lib/review/signoff-store.mjs';
import { LOCKED } from '../plugins/aidrian/lib/jsonl.mjs';
import { answerOwed, markRequestsSent, recordPending } from '../plugins/aidrian/lib/review/pending.mjs';
import {
  BODY_LIMIT, clip, emptyState, HELD_LINE, heldMessage, heldRevision, mergePending, noteLocalOutcome, noteOutcome, owedElsewhere, prunePasses, publishState, readLocalState, readRecord, recordFile, refreshSummary, stateFromComment, summaryBody, unchangedReview, withRecordMemo, withReviewLocks, writeLocalState,
} from '../plugins/aidrian/lib/review/state.mjs';

import { FACT_READS, factReads, READING_MARK, tally } from './git-call-log.mjs';
import { clean as runClean, repo as runRepo } from './review-run-fixture.mjs';

const LIMIT = 65_536;
// A write on a private repository, from inside the team, whose checks pass every string: these tests are about the
// record's size and markers, not its text (test/review-publish.test.mjs holds the checks).
const OPEN = { reading: { visibility: 'PRIVATE', inside: true }, checker: { allows: () => true } };
const records = (body) => (body.match(/aidrian-review-state(?:-br|-held)?:/gu) ?? []).length;

function lockingProject(t) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-review-lock-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, '.aidrian'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: 'state' } }));
  return projectAt(dir);
}

test('authority entries preserve independent passes and refuse changed selected evidence before either store writes', (t) => {
  const project = lockingProject(t);
  const head = 'd'.repeat(40);
  const repo = 'locking/authority';
  const original = fs.openSync;
  let interleave = null;
  t.mock.method(fs, 'openSync', (file, ...args) => {
    if (interleave && String(file).includes('.lock.')) {
      const change = interleave;
      interleave = null;
      change();
    }
    return original(file, ...args);
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const routes = [
    ['flow', recordSignoff, (state) => { state.signoffable.flows = []; }],
    ['overrule', recordOverrule, (state) => { state.disputes.items = []; }],
    ['accept', recordAccept, (state) => { state.invariants.items[0].state = 'violated'; }],
    ['stage', recordStageSignoff, (state) => { state.quotaStops[0].choice = 'retry'; }],
  ];
  for (const [index, [route, call, invalidate]] of routes.entries()) {
    for (const refuse of [false, true]) {
      const pr = 100 + index * 2 + Number(refuse);
      const state = {
        ...emptyState(pr, repo), rounds: [{ head, at: 'same' }],
        signoffable: { head, flows: ['flow'] },
        disputes: { head, items: [{ flow: 'flow', invariant: 'invariant' }] },
        invariants: { head, items: [{ flow: 'flow', invariant: 'invariant', state: 'unverified' }] },
        quotaStops: [{ head, stage: 'independent', reviewer: 'critic', choice: 'human', at: 'same' }],
      };
      writeLocalState(project, state);
      const target = recordFile(project, pr, repo);
      let bytes;
      interleave = () => {
        const concurrent = readLocalState(project, pr, repo);
        if (refuse) invalidate(concurrent);
        else concurrent.passes.independent = { head, reviewer: 'critic', open: 0, findings: 0 };
        writeLocalState(project, concurrent);
        bytes = fs.readFileSync(target, 'utf8');
      };
      const run = () => call(project, {
        pr, repo, flow: 'flow', invariant: 'invariant', stage: 'independent', head, by: 'tester',
        reason: 'outside evidence', evidence: 'https://example.test/approval',
        checkEvidence: () => { assert.equal(interleave !== null, true, 'forge evidence runs before acquisition'); return 'comment'; },
      });
      if (refuse) {
        assert.throws(run, /changed while/u, route);
        assert.equal(fs.readFileSync(target, 'utf8'), bytes, route);
        assert.equal(fs.existsSync(signoffFile(repo, pr)), false, 'no companion was written');
      } else {
        run();
        const saved = readLocalState(project, pr, repo);
        assert.ok(saved.passes.independent, route);
        if (route === 'flow') assert.equal(readHumanSignoffs({ repo, pr }).flows.flow.head, head);
        if (route === 'overrule') assert.equal(saved.overrulings[0].invariant, 'invariant');
        if (route === 'accept') assert.equal(saved.acceptances[0].invariant, 'invariant');
        if (route === 'stage') assert.equal(saved.quotaStops[0].signoff.by, 'tester');
      }
      assert.equal(interleave, null, `${route}: the race ran`);
    }
  }
});

test('a lower-revision legacy source cannot hide a concurrent pass replacement', (t) => {
  const project = lockingProject(t);
  const head = 'e'.repeat(40);
  const state = { ...emptyState(121, 'o/r'), rounds: [{ head, at: 'same' }], passes: { p: { head, open: 0, findings: 0 } } };
  writeLocalState(project, state);
  const target = recordFile(project, 121, 'o/r');
  const legacy = path.join(path.dirname(target), 'pr-121-review.json');
  const old = { ...structuredClone(state), revision: 0 };
  writeFileSync(legacy, JSON.stringify(old));
  const stale = readLocalState(project, 121, 'o/r');
  old.passes.p.open = 1;
  writeFileSync(legacy, JSON.stringify(old));
  stale.passes.p.open = 2;
  const before = [target, legacy].map((file) => fs.readFileSync(file, 'utf8'));
  assert.throws(() => writeLocalState(project, stale), /changed pass/u);
  assert.deepEqual([target, legacy].map((file) => fs.readFileSync(file, 'utf8')), before);
});

test('source serialization completes before the protected companion callback', (t) => {
  const project = lockingProject(t);
  const state = emptyState(122, 'o/r');
  writeLocalState(project, state);
  const target = recordFile(project, 122, 'o/r');
  const before = fs.readFileSync(target, 'utf8');
  state.circular = state;
  let wrote = false;
  assert.throws(() => writeLocalState(project, state, { beforeWrite: () => { wrote = true; } }), /circular/u);
  assert.equal(wrote, false);
  assert.equal(fs.readFileSync(target, 'utf8'), before);
});

test('a real second process cannot enter a held review transaction', (t) => {
  const project = lockingProject(t);
  const state = emptyState(123, 'o/r');
  writeLocalState(project, state);
  const target = recordFile(project, 123, 'o/r');
  const before = fs.readFileSync(target, 'utf8');
  const code = `
    import { projectAt } from './plugins/aidrian/lib/project.mjs';
    import { noteLocalOutcome } from './plugins/aidrian/lib/review/state.mjs';
    import { LOCKED } from './plugins/aidrian/lib/jsonl.mjs';
    let now = Date.now(); Date.now = () => now += 6000;
    try { noteLocalOutcome(projectAt(process.argv[1]), 123, 'o/r', { status: 'error' }); process.exitCode = 2; }
    catch (error) { if (error.code !== LOCKED) throw error; console.log('excluded'); }
  `;
  withReviewLocks(project, 123, 'o/r', () => {
    // process-proof: another process has no reentrant lock map and must refuse the parent's live review lock.
    const child = spawnSync(process.execPath, ['--import', './scripts/test-state.mjs', '--input-type=module', '-e', code, project.root], { encoding: 'utf8' });
    assert.equal(child.status, 0, child.stderr);
    assert.equal(child.stdout.trim(), 'excluded');
  });
  assert.equal(fs.readFileSync(target, 'utf8'), before);
  noteLocalOutcome(project, 123, 'o/r', { status: 'incomplete' });
  assert.equal(readLocalState(project, 123, 'o/r').outcome.status, 'incomplete');
});

test('recordPass reopens a finished outcome after an independent attest and refuses a divergent same-pass attest', (t) => {
  const project = lockingProject(t);
  const head = 'f'.repeat(40);
  const original = fs.openSync;
  let interleave;
  t.mock.method(fs, 'openSync', (file, ...args) => {
    if (interleave && String(file).includes('.lock.')) {
      const change = interleave;
      interleave = null;
      change();
    }
    return original(file, ...args);
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  for (const same of [false, true]) {
    const pr = same ? 125 : 124;
    writeLocalState(project, { ...emptyState(pr, 'o/r'), rounds: [{ head, at: 'same' }], outcome: { head, status: 'received' } });
    const target = recordFile(project, pr, 'o/r');
    let bytes;
    interleave = () => {
      recordPass(project, { pr, repo: 'o/r', head, pass: 'p', reviewer: 'critic', findings: 1, fixed: 0 });
      bytes = fs.readFileSync(target, 'utf8');
    };
    const run = () => recordPass(project, { pr, repo: 'o/r', head, pass: same ? 'p' : 'q', reviewer: 'critic', findings: 0, fixed: 0 });
    if (same) {
      assert.throws(run, /changed pass/u);
      assert.equal(fs.readFileSync(target, 'utf8'), bytes);
    } else {
      run();
      const saved = readLocalState(project, pr, 'o/r');
      assert.deepEqual(Object.keys(saved.passes).sort(), ['p', 'q']);
      assert.equal(saved.outcome.status, 'incomplete');
    }
    assert.equal(interleave, null);
  }
});

const violated = { flow: 'pay', invariant: 'total', verdict: 'violated', evidence: 'src/pay.js:1', reason: 'total differs' };

test('a zero-finding violated attest reopens both finished outcomes, but holds and unselected passes do not', (t) => {
  const project = lockingProject(t);
  const head = 'a'.repeat(40);
  let pr = 200;
  for (const status of ['received', 'none_needed', 'dispatch', 'fix_required']) {
    for (const selected of [true, false]) {
      for (const verdict of ['violated', 'holds']) {
        pr++;
        const state = { ...emptyState(pr, 'o/r'), outcome: { head, status }, planNote: { current: selected ? ['p'] : ['q'] } };
        writeLocalState(project, state);
        recordPass(project, { pr, repo: 'o/r', head, pass: 'p', reviewer: 'critic', findings: 0, fixed: 0, verdictsText: JSON.stringify([{ ...violated, verdict }]) });
        const saved = readLocalState(project, pr, 'o/r');
        const reopen = ['received', 'none_needed'].includes(status) && selected && verdict === 'violated';
        assert.equal(saved.outcome.status, reopen ? 'incomplete' : status, `${status}/${selected}/${verdict}`);
        assert.equal(saved.passes.p.open, 0);
        assert.equal(saved.outcome.head, head);
        if (reopen) assert.match(saved.outcome.reason, /p.*pay.*total.*aidrian pr review/u);
      }
    }
  }
});

test('an unrelated attest preserves only completed exact-pair rulings that still answer every recording', (t) => {
  const project = lockingProject(t);
  const head = 'b'.repeat(40);
  const old = 'c'.repeat(40);
  // The completed step's own-head dispute saves answers; a counted carry saves only its origin.
  const cases = [
    ['own head', () => {}, true],
    ['counted carry', (s) => { s.disputes.items[0].carried_from = old; s.overrulings[0].head = old; }, true],
    ['counted carried judge after switch off', (s) => { s.disputes.items[0].carried_from = old; s.overrulings[0].head = old; s.overrulings[0].by = 'judge:critic'; }, true],
    ['counted judge after switch off', (s) => { s.overrulings[0].by = 'judge:critic'; }, true],
    ['legacy own ruling with completed answers', (s) => { delete s.overrulings[0].answers; }, true],
    ['raw ruling alone', (s) => { delete s.disputes; }, false],
    ['raw judge', (s) => { s.overrulings[0].by = 'judge:critic'; s.disputes.items = []; }, false],
    ['unrelated dispute flow', (s) => { s.disputes.items[0].flow = 'other'; }, false],
    ['unrelated dispute invariant', (s) => { s.disputes.items[0].invariant = 'other'; }, false],
    ['unrelated ruling flow', (s) => { s.overrulings[0].flow = 'other'; }, false],
    ['unrelated ruling invariant', (s) => { s.overrulings[0].invariant = 'other'; }, false],
    ['uncounted carry', (s) => { s.overrulings[0].head = old; }, false],
    ['legacy dispute', (s) => { delete s.disputes.items[0].answers; }, false],
    ['stale dispute answers', (s) => { s.disputes.items[0].answers = ['old-recording']; }, false],
    ['stale ruling answers', (s) => { s.overrulings[0].answers = ['old-recording']; }, false],
    ['carried legacy ruling', (s) => { s.disputes.items[0] = { flow: 'pay', invariant: 'total', carried_from: old }; s.overrulings[0].head = old; delete s.overrulings[0].answers; }, false],
    ['unresolved violated pair', (s) => { s.invariants.items.push({ flow: 'pay', invariant: 'total', state: 'violated' }); }, false],
    ['unresolved unverified pair', (s) => { s.invariants.items.push({ flow: 'pay', invariant: 'total', state: 'unverified' }); }, false],
    ['unrelated unresolved pair', (s) => { s.invariants.items.push({ flow: 'other', invariant: 'total', state: 'violated' }); }, true],
    ['missing invariant snapshot', (s) => { delete s.invariants; }, false],
    ...['disputes', 'invariants'].flatMap((key) => [
      [`${key} wrong head`, (s) => { s[key].head = old; }, false],
      [`${key} missing items`, (s) => { delete s[key].items; }, false],
      [`${key} non-array items`, (s) => { s[key].items = {}; }, false],
      ...[null, [], {}, { flow: 'pay' }, { flow: '', invariant: 'total' }].map((entry) =>
        [`${key} malformed entry ${JSON.stringify(entry)}`, (s) => { s[key].items.push(entry); }, false]),
    ]),
    ['invalid invariant state', (s) => { s.invariants.items.push({ flow: 'other', invariant: 'x', state: 'holds' }); }, false],
    ['own head masquerading as carry', (s) => { s.disputes.items[0].carried_from = head; delete s.disputes.items[0].answers; delete s.overrulings[0].answers; }, false],
    ...[null, '', false, 7, {}, 'not-a-commit'].map((value) =>
      [`malformed carry ${JSON.stringify(value)}`, (s) => { s.disputes.items[0].carried_from = value; }, false]),
    ['removed recording', (s) => { s.disputes.items[0].answers.push('removed'); s.overrulings[0].answers.push('removed'); }, false],
    ['added recording', (s) => { s.passes.extra = { ...s.passes.p, recording: 'added' }; }, false],
    ...[null, [], 'digest', [null], ['']].flatMap((answers) => [
      [`malformed dispute answers ${JSON.stringify(answers)}`, (s) => { s.disputes.items[0].answers = answers; }, false],
      [`malformed ruling answers ${JSON.stringify(answers)}`, (s) => { s.overrulings[0].answers = answers; }, false],
    ]),
    ['no raw ruling', (s) => { s.overrulings = []; }, false],
    ['malformed raw ruling', (s) => { s.overrulings = [null]; }, false],
  ];
  writeFileSync(path.join(project.root, '.aidrian.local.json'), JSON.stringify({ unattendedSignoff: 'off' }));
  for (const [index, [label, change, stands]] of cases.entries()) {
    const pr = 300 + index;
    const state = {
      ...emptyState(pr, 'o/r'), outcome: { head, status: 'received' },
      passes: {
        p: { head, reviewer: 'critic', open: 0, findings: 0, recording: 'original', verdicts: [violated] },
        backer: { head, reviewer: 'backer', open: 0, findings: 0, verdicts: [{ ...violated, verdict: 'holds' }] },
      },
      disputes: { head, items: [{ flow: 'pay', invariant: 'total', answers: ['original'], covered: ['src/pay.js'], support: {
        version: 1, inputs: [{ pass: 'p', reviewer: 'critic', head }, { pass: 'backer', reviewer: 'backer', head }],
        backers: [{ pass: 'backer', verdict: 'holds' }],
      } }] },
      invariants: { head, items: [] },
      overrulings: [{ head, flow: 'pay', invariant: 'total', answers: ['original'], by: 'human' }],
    };
    change(state);
    writeLocalState(project, state);
    recordPass(project, { pr, repo: 'o/r', head, pass: 'unrelated', reviewer: 'critic', findings: 0, fixed: 0 });
    const saved = readLocalState(project, pr, 'o/r');
    assert.equal(saved.outcome.status, stands ? 'received' : 'incomplete', label);
    assert.equal(saved.passes.p.recording, 'original', label);
  }
});

test('identical violated text recorded again invalidates a completed own-head or carried ruling', (t) => {
  const project = lockingProject(t);
  const head = 'd'.repeat(40);
  for (const carry of [false, true]) {
    const pr = carry ? 401 : 400;
    recordPass(project, { pr, repo: 'o/r', head, pass: 'p', reviewer: 'critic', findings: 0, fixed: 0, verdictsText: JSON.stringify([violated]) });
    const state = readLocalState(project, pr, 'o/r');
    const recording = state.passes.p.recording;
    const from = carry ? 'e'.repeat(40) : head;
    state.outcome = { head, status: 'received' };
    state.disputes = { head, items: [{ flow: 'pay', invariant: 'total', ...(carry ? { carried_from: from } : { answers: [recording] }) }] };
    state.invariants = { head, items: [] };
    state.overrulings = [{ head: from, flow: 'pay', invariant: 'total', answers: [recording] }];
    writeLocalState(project, state);
    recordPass(project, { pr, repo: 'o/r', head, pass: 'p', reviewer: 'critic', findings: 0, fixed: 0, verdictsText: JSON.stringify([violated]) });
    const saved = readLocalState(project, pr, 'o/r');
    assert.notEqual(saved.passes.p.recording, recording);
    assert.equal(saved.outcome.status, 'incomplete');
  }
});

test('adding or removing a violated recording by attest invalidates own-head and carried answers', (t) => {
  const project = lockingProject(t);
  const head = 'd'.repeat(40);
  let pr = 420;
  for (const carry of [false, true]) {
    for (const remove of [false, true]) {
      pr++;
      const attest = (pass, verdict) => recordPass(project, { pr, repo: 'o/r', head, pass, reviewer: 'critic', findings: 0, fixed: 0,
        verdictsText: JSON.stringify([{ ...violated, verdict }]) });
      attest('p', 'violated');
      attest('q', remove ? 'violated' : 'holds');
      const state = readLocalState(project, pr, 'o/r');
      const answers = Object.values(state.passes).filter((p) => p.verdicts[0].verdict === 'violated').map((p) => p.recording).sort();
      const from = carry ? 'e'.repeat(40) : head;
      state.outcome = { head, status: 'received' };
      state.disputes = { head, items: [{ flow: 'pay', invariant: 'total', ...(carry ? { carried_from: from } : { answers }) }] };
      state.invariants = { head, items: [] };
      state.overrulings = [{ head: from, flow: 'pay', invariant: 'total', answers }];
      writeLocalState(project, state);
      attest('q', remove ? 'holds' : 'violated');
      const saved = readLocalState(project, pr, 'o/r');
      assert.equal(saved.outcome.status, 'incomplete', `${carry}/${remove}`);
      assert.equal(saved.passes.p.recording, state.passes.p.recording, 'the remaining violation still has its original identity');
    }
  }
});

test('locked attest reevaluates merged violated recordings before saving a finished outcome', (t) => {
  const project = lockingProject(t);
  const head = 'f'.repeat(40);
  const original = fs.openSync;
  let interleave;
  t.mock.method(fs, 'openSync', (file, ...args) => {
    if (interleave && String(file).includes('.lock.')) {
      const change = interleave;
      interleave = null;
      change();
    }
    return original(file, ...args);
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  for (const same of [false, true]) {
    const pr = same ? 411 : 410;
    writeLocalState(project, {
      ...emptyState(pr, 'o/r'), rounds: [{ head, at: 'same' }], outcome: { head, status: 'received' },
      passes: {
        p: { head, open: 0, findings: 0, recording: 'original', verdicts: [violated] },
        backer: { head, reviewer: 'backer', open: 0, findings: 0, verdicts: [{ ...violated, verdict: 'holds' }] },
      },
      disputes: { head, items: [{ flow: 'pay', invariant: 'total', answers: ['original'], support: {
        version: 1, inputs: [{ pass: 'p', reviewer: 'critic', head }, { pass: 'backer', reviewer: 'backer', head }],
        backers: [{ pass: 'backer', verdict: 'holds' }],
      } }] },
      invariants: { head, items: [] },
      overrulings: [{ head, flow: 'pay', invariant: 'total', answers: ['original'] }],
    });
    let bytes;
    interleave = () => {
      // Another writer's finished snapshot contains the same violation with a new identity. The outer attest's
      // prelock read saw the answered recording: only its locked callback can revoke the merged outcome.
      const concurrent = readLocalState(project, pr, 'o/r');
      concurrent.passes.p = { head, open: 0, findings: 0, recording: 'concurrent', verdicts: [violated] };
      writeLocalState(project, concurrent);
      bytes = fs.readFileSync(recordFile(project, pr, 'o/r'), 'utf8');
    };
    const run = () => recordPass(project, { pr, repo: 'o/r', head, pass: same ? 'p' : 'q', reviewer: 'critic', findings: 0, fixed: 0 });
    if (same) {
      assert.throws(run, /changed pass/u);
      assert.equal(fs.readFileSync(recordFile(project, pr, 'o/r'), 'utf8'), bytes);
    } else {
      run();
      const saved = readLocalState(project, pr, 'o/r');
      assert.deepEqual(Object.keys(saved.passes).sort(), ['backer', 'p', 'q']);
      assert.equal(saved.outcome.status, 'incomplete');
      assert.match(saved.outcome.reason, /p.*pay.*total/u);
    }
    assert.equal(interleave, null);
  }
});

test('completed support preserves identical, unrelated, legacy and release attestations without new ruling authority', (t) => {
  const project = lockingProject(t);
  const head = 'f'.repeat(40);
  const old = 'e'.repeat(40);
  let pr = 440;
  for (const kind of ['identical', 'reason', 'unrelated', 'judge switch off', 'counted carry', 'legacy own', 'release', 'changed head', 'another backer']) {
    pr++;
    const state = withCountedSupport(emptyState(pr, 'o/r'), head);
    if (kind === 'judge switch off') state.overrulings[0].by = 'judge:critic';
    if (kind === 'legacy own') delete state.overrulings[0].answers;
    if (kind === 'counted carry') {
      state.overrulings[0].head = old;
      state.disputes.items[0].carried_from = old;
    }
    if (kind === 'another backer') {
      state.passes.other = structuredClone(state.passes.backer);
      state.planNote.current.push('other');
      state.planNote.passes.other = { reviewer: 'other' };
    }
    if (kind === 'release') {
      state.passes.backer.list = [];
      state.passes.backer.carried = [{ id: 'R1-1', mint: '00000001', title: 'Old residual', severity: 'medium', disposition: 'accepted_residual', state: 'accepted', accepted_by: 'table', attested: old }];
    }
    writeLocalState(project, state);
    const verdicts = structuredClone(state.passes.backer.verdicts);
    if (kind === 'reason') verdicts[0].reason = 'the same evidence, explained differently';
    if (kind === 'another backer') verdicts[0].evidence = 'src/app.js:2';
    recordPass(project, { pr, repo: 'o/r', head: kind === 'changed head' ? old : head,
      pass: kind === 'unrelated' ? 'unselected' : 'backer', reviewer: 'backer', findings: 0, fixed: 0,
      verdictsText: kind === 'release' ? null : JSON.stringify(verdicts),
      ...(kind === 'release' ? { findingsText: JSON.stringify([{ id: 'R1-1', title: 'Old residual', severity: 'medium', likelihood: 'contrived', affects: 'users', cost: 'bounded', state: 'fixed' }]) } : {}),
    });
    const saved = readLocalState(project, pr, 'o/r');
    assert.equal(saved.outcome.status, ['changed head', 'another backer'].includes(kind) ? 'incomplete' : 'received', kind);
    assert.deepEqual(saved.overrulings, state.overrulings, kind);
    if (kind === 'release') {
      assert.deepEqual(saved.passes.backer.verdicts, verdicts, 'release retains the effective backing judgments');
      assert.equal(saved.index['R1-1'].state, 'fixed');
    }
  }
});

test('withdrawn support is rechecked under lock and changed completed authority refuses without writing', (t) => {
  const project = lockingProject(t);
  const head = 'f'.repeat(40);
  const original = fs.openSync;
  let interleave;
  t.mock.method(fs, 'openSync', (file, ...args) => {
    if (interleave && String(file).includes('.lock.')) {
      const change = interleave;
      interleave = null;
      change();
    }
    return original(file, ...args);
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  for (const change of ['withdraw', 'attest', 'plan', 'dispute', 'support', 'outcome', 'revoked']) {
    const pr = 460 + ['withdraw', 'attest', 'plan', 'dispute', 'support', 'outcome', 'revoked'].indexOf(change);
    writeLocalState(project, withCountedSupport(emptyState(pr, 'o/r'), head));
    const target = recordFile(project, pr, 'o/r');
    let bytes;
    interleave = () => {
      if (change === 'attest') {
        recordPass(project, { pr, repo: 'o/r', head, pass: 'backer', reviewer: 'backer', findings: 0, fixed: 0 });
        return;
      }
      const concurrent = readLocalState(project, pr, 'o/r');
      if (change === 'withdraw') concurrent.passes.backer.verdicts = [];
      if (change === 'plan') concurrent.planNote.passes.backer.reviewer = 'critic';
      if (change === 'dispute') concurrent.disputes.items[0].answers = ['another-recording'];
      if (change === 'support') concurrent.disputes.items[0].support.inputs.pop();
      if (change === 'outcome') concurrent.outcome.at = 'another-completion';
      if (change === 'revoked') concurrent.outcome.status = 'incomplete';
      writeLocalState(project, concurrent);
      bytes = fs.readFileSync(target, 'utf8');
    };
    const run = () => recordPass(project, { pr, repo: 'o/r', head, pass: 'unrelated', reviewer: 'other', findings: 0, fixed: 0 });
    if (['withdraw', 'attest'].includes(change)) {
      run();
      const saved = readLocalState(project, pr, 'o/r');
      assert.equal(saved.outcome.status, 'incomplete', 'the opening read still had support; only the locked decision sees withdrawal');
      assert.deepEqual(saved.passes.backer.verdicts, []);
      assert.ok(saved.passes.unrelated, 'the independent attest itself was retained');
    } else {
      assert.throws(run, /changed while.*run.*again/iu, change);
      assert.equal(fs.readFileSync(target, 'utf8'), bytes, 'unsafe authority reconciliation writes nothing');
    }
    assert.equal(interleave, null, 'the independent write occurred');
  }
});

test('pending callers retain concurrent marks and refuse a busy review path without writing', (t) => {
  const project = lockingProject(t);
  const head = 'a'.repeat(40);
  recordPending(project, { pr: 126, repo: 'o/r', kind: 'request', head, by: 'first' });
  const target = recordFile(project, 126, 'o/r');
  const original = fs.openSync;
  let interleave = true;
  t.mock.method(fs, 'openSync', (file, ...args) => {
    if (interleave && String(file).includes('.lock.')) {
      interleave = false;
      recordPending(project, { pr: 126, repo: 'o/r', kind: 'request', head, by: 'second' });
    }
    return original(file, ...args);
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  assert.equal(markRequestsSent(project, 126, head, 'o/r'), 2);
  assert.deepEqual(readLocalState(project, 126, 'o/r').pending.map((entry) => [entry.by, entry.sent.head]), [['first', head], ['second', head]]);
  const generation = Math.max(...fs.readdirSync(path.dirname(target)).map((name) => Number(new RegExp(`^${path.basename(target)}.lock.(\\d+)$`, 'u').exec(name)?.[1] ?? 0))) + 1;
  const lock = `${target}.lock.${generation}`;
  writeFileSync(lock, JSON.stringify({ pid: process.pid, host: hostname(), nonce: 'busy' }));
  const before = fs.readFileSync(target, 'utf8');
  let now = Date.now();
  t.mock.method(Date, 'now', () => (now += 6000));
  const answer = () => answerOwed(project, 126, 'request', { head, by: 'bot', repo: 'o/r', isAncestor: () => true });
  for (const call of [
    () => recordPending(project, { pr: 126, repo: 'o/r', kind: 'request', head, by: 'third' }),
    () => markRequestsSent(project, 126, head, 'o/r'),
    answer,
  ]) {
    assert.throws(call, (error) => error.code === LOCKED);
    assert.equal(fs.readFileSync(target, 'utf8'), before);
  }
  writeFileSync(`${lock}.released`, '');
  assert.equal(answer(), 1);
  assert.ok(readLocalState(project, 126, 'o/r').pending.every((entry) => entry.sent && entry.answered));
});

test('concurrent equal-time changes to one pass refuse without replacing the first result', (t) => {
  const project = lockingProject(t);
  const initial = emptyState(7, 'o/r');
  initial.rounds = [{ head: 'a'.repeat(40), at: '2026-01-01' }];
  initial.passes.p = { head: 'a'.repeat(40), at: '2026-01-01', findings: 0, open: 0 };
  writeLocalState(project, initial);
  const first = readLocalState(project, 7, 'o/r');
  const second = readLocalState(project, 7, 'o/r');
  first.passes.p = { ...first.passes.p, findings: 1, open: 1 };
  second.passes.p = { ...second.passes.p, findings: 2, open: 2 };
  writeLocalState(project, first);
  const before = fs.readFileSync(recordFile(project, 7, 'o/r'), 'utf8');
  assert.throws(() => writeLocalState(project, second), /changed.*pass|pass.*changed/u);
  assert.equal(fs.readFileSync(recordFile(project, 7, 'o/r'), 'utf8'), before);
});

test('snapshot reconciliation preserves independent results, coalesces identical results and refuses stale deletions', (t) => {
  const project = lockingProject(t);
  const head = 'a'.repeat(40);
  for (const memo of [false, true]) {
    const run = () => {
      const pr = memo ? 12 : 11;
      writeLocalState(project, { ...emptyState(pr, 'o/r'), rounds: [{ head, at: 'same' }] });
      const a = readLocalState(project, pr, 'o/r');
      const b = readLocalState(project, pr, 'o/r');
      a.passes.a = { head, at: 'same', open: 1, findings: 1 };
      b.passes.b = { head, at: 'earlier', open: 0, findings: 0 };
      writeLocalState(project, a);
      writeLocalState(project, b);
      assert.deepEqual(Object.keys(readLocalState(project, pr, 'o/r').passes).sort(), ['a', 'b']);
      const c = readLocalState(project, pr, 'o/r');
      const d = readLocalState(project, pr, 'o/r');
      c.passes.a.open = d.passes.a.open = 2;
      writeLocalState(project, c);
      writeLocalState(project, d);
      const replacing = readLocalState(project, pr, 'o/r');
      const deleting = readLocalState(project, pr, 'o/r');
      delete deleting.passes.a;
      replacing.passes.a.open = 3;
      writeLocalState(project, replacing);
      const target = recordFile(project, pr, 'o/r');
      const before = fs.readFileSync(target, 'utf8');
      assert.throws(() => writeLocalState(project, deleting), /changed pass/u);
      assert.equal(fs.readFileSync(target, 'utf8'), before);
      const noSnapshot = structuredClone(replacing);
      noSnapshot.passes.a.open = 4;
      assert.throws(() => writeLocalState(project, noSnapshot), /without an opening snapshot/u);
      assert.equal(fs.readFileSync(target, 'utf8'), before);
    };
    if (memo) withRecordMemo(run);
    else run();
  }
});

test('an opening-read race retains the bytes actually observed, and a remote selection has a distinct baseline', (t) => {
  const project = lockingProject(t);
  const head = 'b'.repeat(40);
  const initial = { ...emptyState(21, 'o/r'), rounds: [{ head, at: '2026-01-01T00:00:00Z' }], passes: { p: { head, reviewer: 'code-reviewer', open: 0, findings: 0 } } };
  writeLocalState(project, initial);
  const target = recordFile(project, 21, 'o/r');
  const next = structuredClone(readLocalState(project, 21, 'o/r'));
  next.passes.p.open = 1;
  const original = fs.readSync;
  let landed = false;
  t.mock.method(fs, 'readSync', (...args) => {
    const count = original(...args);
    if (!landed && args[1].subarray(0, count).toString().includes('"pr": 21')) {
      landed = true;
      writeFileSync(target, JSON.stringify(next));
    }
    return count;
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const stale = readLocalState(project, 21, 'o/r');
  assert.equal(stale.passes.p.open, 0);
  stale.passes.p.open = 2;
  const before = fs.readFileSync(target, 'utf8');
  assert.throws(() => writeLocalState(project, stale), /changed pass/u);
  assert.equal(fs.readFileSync(target, 'utf8'), before);
  const remote = { ...next, revision: 90, passes: { p: { head, reviewer: 'code-reviewer', open: 0, findings: 0 } } };
  const comments = [{ id: 1, author_association: 'MEMBER', body: summaryBody(remote, null, 'x', OPEN) }];
  assert.equal(stateFromComment(comments[0].body, 21).passes.p.open, 0, 'the posted fixture retains its selected pass');
  const selected = readRecord(project, 21, comments, 'o/r').state;
  assert.equal(selected.revision, 90, 'the remote record, not a local fallback, is selected');
  assert.equal(selected.passes.p.open, 0);
  selected.passes.q = { head, open: 0, findings: 0 };
  const concurrent = readLocalState(project, 21, 'o/r');
  concurrent.passes.r = { head, open: 1, findings: 1 };
  writeLocalState(project, concurrent);
  writeLocalState(project, selected);
  assert.deepEqual(Object.keys(readLocalState(project, 21, 'o/r').passes).sort(), ['p', 'q', 'r']);
  const absentRemote = { ...remote, pr: 22 };
  const absent = readRecord(project, 22, [{ ...comments[0], body: summaryBody(absentRemote, null, 'x', OPEN) }], 'o/r').state;
  assert.equal(absent.revision, 90);
  absent.passes.q = { head, open: 0, findings: 0 };
  writeLocalState(project, { ...emptyState(22, 'o/r'), rounds: absentRemote.rounds, passes: { r: { head, open: 1, findings: 1 } } });
  writeLocalState(project, absent);
  assert.deepEqual(Object.keys(readLocalState(project, 22, 'o/r').passes).sort(), ['p', 'q', 'r']);
});

test('a newly discovered source refuses before persistence, and owed sources are adopted before decide', (t) => {
  const project = lockingProject(t);
  const state = emptyState(31, 'o/r');
  writeLocalState(project, state);
  const target = recordFile(project, 31, 'o/r');
  const before = fs.readFileSync(target, 'utf8');
  const original = fs.openSync;
  let landed = false;
  t.mock.method(fs, 'openSync', (file, ...args) => {
    if (!landed && String(file).startsWith(`${target}.lock.`)) {
      landed = true;
      writeFileSync(recordFile(project, 31, 'other/r'), JSON.stringify(emptyState(31, 'other/r')));
    }
    return original(file, ...args);
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  assert.throws(() => writeLocalState(project, state), /paths changed/u);
  assert.equal(fs.readFileSync(target, 'utf8'), before);
  const source = { ...emptyState(31, 'other/r'), pending: [{ id: 'owed', kind: 'review', repo: 'o/r', head: 'a'.repeat(40) }] };
  writeFileSync(recordFile(project, 31, 'other/r'), JSON.stringify(source));
  const sourceText = fs.readFileSync(recordFile(project, 31, 'other/r'), 'utf8');
  assert.throws(() => writeLocalState(project, state, { decide: () => {
    assert.equal(state.pending[0].id, 'owed');
    throw new Error('semantic refusal');
  } }), /semantic refusal/u);
  assert.equal(fs.readFileSync(target, 'utf8'), before);
  assert.equal(fs.readFileSync(recordFile(project, 31, 'other/r'), 'utf8'), sourceText);
  const stringify = JSON.stringify;
  const failingSource = t.mock.method(JSON, 'stringify', (value, ...args) => {
    if (value?.repo === 'other/r' && value.pending?.[0]?.moved) throw new Error('source serialization refused');
    return stringify(value, ...args);
  });
  let companionWritten = false;
  assert.throws(() => writeLocalState(project, readLocalState(project, 31, 'o/r'), { beforeWrite: () => { companionWritten = true; } }), /source serialization refused/u);
  assert.equal(companionWritten, false);
  assert.equal(fs.readFileSync(target, 'utf8'), before);
  assert.equal(fs.readFileSync(recordFile(project, 31, 'other/r'), 'utf8'), sourceText);
  failingSource.mock.restore();
  writeLocalState(project, readLocalState(project, 31, 'o/r'));
  assert.equal(readLocalState(project, 31, 'o/r').pending[0].id, 'owed');
  assert.equal(readLocalState(project, 31, 'other/r').pending[0].moved, 'o/r');
});

test('authority eligibility compares equally adopted owed sources and still refuses concurrent changes', (t) => {
  const project = lockingProject(t);
  const head = 'a'.repeat(40);
  for (const remote of [false, true]) {
    const pr = remote ? 133 : 132;
    writeLocalState(project, emptyState(pr, 'o/r'));
    const sourceFile = recordFile(project, pr, 'other/r');
    const source = { ...emptyState(pr, 'other/r'), pending: [{ id: 'owed', kind: 'review', repo: 'o/r', head }] };
    writeFileSync(sourceFile, JSON.stringify(source));
    const read = () => {
      if (!remote) return readLocalState(project, pr, 'o/r');
      const posted = { ...readLocalState(project, pr, 'o/r'), revision: 50 };
      return readRecord(project, pr, [{ id: 1, author_association: 'MEMBER', body: summaryBody(posted, null, 'x', OPEN) }], 'o/r').state;
    };
    const stale = read();
    const changed = { ...source, pending: [...source.pending, { id: 'new', kind: 'review', repo: 'o/r', head }] };
    writeFileSync(sourceFile, JSON.stringify(changed));
    const target = recordFile(project, pr, 'o/r');
    const before = [target, sourceFile].map(file => fs.readFileSync(file, 'utf8'));
    let companion = false;
    assert.throws(() => writeLocalState(project, stale, {
      decide: unchangedReview(pr), beforeWrite: () => { companion = true; },
    }), /changed while/u);
    assert.equal(companion, false);
    assert.deepEqual([target, sourceFile].map(file => fs.readFileSync(file, 'utf8')), before);
    const fresh = read();
    writeLocalState(project, fresh, { decide: unchangedReview(pr) });
    assert.deepEqual(readLocalState(project, pr, 'o/r').pending.map(entry => entry.id), ['owed', 'new']);
    assert.ok(readLocalState(project, pr, 'other/r').pending.every(entry => entry.moved === 'o/r'));
  }
});

test('newer posted eligibility includes unchanged opening local and foreign obligations', (t) => {
  const project = lockingProject(t);
  const head = 'a'.repeat(40);
  const pending = [{ id: 'local', kind: 'review', repo: 'o/r', head }];
  const seed = { ...emptyState(134, 'o/r'), rounds: [{ head, at: 'same' }], pending };
  writeLocalState(project, seed);
  const source = recordFile(project, 134, 'other/r');
  writeFileSync(source, JSON.stringify({ ...emptyState(134, 'other/r'), pending: [{ ...pending[0], id: 'foreign' }] }));
  const remote = { ...structuredClone(seed), revision: 50, pending: [] };
  const opening = () => {
    const comments = [{ id: 1, author_association: 'MEMBER', body: summaryBody(remote, null, 'x', OPEN) }];
    const { state, local } = readRecord(project, 134, comments, 'o/r');
    state.pending = mergePending(local?.pending, state.pending);
    return state;
  };
  const fresh = opening();
  writeLocalState(project, fresh, { decide: unchangedReview(134) });
  assert.deepEqual(readLocalState(project, 134, 'o/r').pending.map(entry => entry.id), ['local', 'foreign']);
  remote.revision = 100;
  const stale = opening();
  assert.equal(stale.revision, 100, 'the concurrent-change case also starts from the newer posted copy');
  const concurrent = readLocalState(project, 134, 'o/r');
  concurrent.pending.push({ ...pending[0], id: 'concurrent' });
  writeLocalState(project, concurrent);
  const target = recordFile(project, 134, 'o/r');
  const before = fs.readFileSync(target, 'utf8');
  let companion = false;
  assert.throws(() => writeLocalState(project, stale, {
    decide: unchangedReview(134), beforeWrite: () => { companion = true; },
  }), /changed while/u);
  assert.equal(companion, false);
  assert.equal(fs.readFileSync(target, 'utf8'), before);
});

test('observed snapshots preserve one filesystem read and parse per memoized record version', (t) => {
  const project = lockingProject(t);
  writeLocalState(project, emptyState(135, 'o/r'));
  const target = recordFile(project, 135, 'o/r');
  const original = { open: fs.openSync, read: fs.readSync, close: fs.closeSync, parse: JSON.parse };
  let descriptor;
  let reads = 0;
  let parses = 0;
  t.mock.method(fs, 'openSync', (file, ...args) => {
    const fd = original.open(file, ...args);
    if (file === target) descriptor = fd;
    return fd;
  });
  t.mock.method(fs, 'readSync', (fd, ...args) => {
    if (fd === descriptor) reads += 1;
    return original.read(fd, ...args);
  });
  t.mock.method(fs, 'closeSync', fd => {
    if (fd === descriptor) descriptor = undefined;
    return original.close(fd);
  });
  t.mock.method(JSON, 'parse', (text, ...args) => {
    const value = original.parse(text, ...args);
    if (value?.pr === 135) parses += 1;
    return value;
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  withRecordMemo(() => {
    readLocalState(project, 135, 'o/r');
    owedElsewhere(project, 135, 'o/r');
    readLocalState(project, 135, 'o/r');
    assert.deepEqual({ reads, parses }, { reads: 1, parses: 1 });
    const replacement = { ...emptyState(135, 'o/r'), revision: 9876, pending: [{ id: 'new', kind: 'review' }] };
    writeFileSync(target, JSON.stringify(replacement));
    assert.equal(readLocalState(project, 135, 'o/r').revision, 9876);
    owedElsewhere(project, 135, 'o/r');
    assert.deepEqual({ reads, parses }, { reads: 2, parses: 2 }, 'a new file version is read and parsed once too');
  });
});

test('flow signoff holds its companion and review locks, and contention changes neither store', (t) => {
  const project = lockingProject(t);
  const head = 'c'.repeat(40);
  const repo = 'lock-test/review';
  writeLocalState(project, { ...emptyState(41, repo), signoffable: { head, flows: ['a', 'b'] } });
  const companion = signoffCompanion(repo, 41);
  withReviewLocks(project, 41, repo, () => {
    recordHumanSignoff({ repo, pr: 41, flow: 'a', head, by: 'tester' });
    recordSignoff(project, { pr: 41, repo, flow: 'b', head, by: 'tester' });
  }, [companion]);
  assert.deepEqual(Object.keys(readHumanSignoffs({ repo, pr: 41 }).flows).sort(), ['a', 'b']);
  const target = recordFile(project, 41, repo);
  const store = signoffFile(repo, 41);
  const before = [target, store].map((file) => fs.readFileSync(file, 'utf8'));
  // A live foreign holder of the protected companion: the clock seam exhausts the existing wait, not a new wait option.
  const generation = Math.max(...fs.readdirSync(path.dirname(store)).map((name) => Number(new RegExp(`^41.json.lock.(\\d+)$`, 'u').exec(name)?.[1] ?? 0))) + 1;
  writeFileSync(`${store}.lock.${generation}`, JSON.stringify({ pid: process.pid, host: hostname(), nonce: 'another-holder' }));
  let now = Date.now();
  t.mock.method(Date, 'now', () => (now += 6000));
  assert.throws(() => recordSignoff(project, { pr: 41, repo, flow: 'a', head, by: 'another' }), (error) => error.code === LOCKED);
  assert.throws(() => recordHumanSignoff({ pr: 41, repo, flow: 'a', head, by: 'another' }), (error) => error.code === LOCKED);
  assert.deepEqual([target, store].map((file) => fs.readFileSync(file, 'utf8')), before);
  fs.writeFileSync(`${store}.lock.${generation}.released`, '');
  noteLocalOutcome(project, 41, repo, { head, status: 'incomplete' });
  assert.equal(readLocalState(project, 41, repo).outcome.status, 'incomplete');
});

// Deterministic text: words drawn from a fixed vocabulary, as prose compresses, and random letters, as nothing does.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const VOCABULARY = Array.from({ length: 600 }, (_, i) => {
  const next = rng(i + 1);
  return Array.from({ length: 3 + Math.floor(next() * 8) }, () => String.fromCharCode(97 + Math.floor(next() * 26))).join('');
});
const prose = (next, words) => Array.from({ length: words }, () => VOCABULARY[Math.floor(next() * VOCABULARY.length)]).join(' ');
const noise = (next, length) => Array.from({ length }, () => String.fromCharCode(33 + Math.floor(next() * 90))).join('');

// A slice result the way an exec reviewer records one: its itemized findings, contracts, notes, and dropped findings.
function sliceResult(next, files, head, findings) {
  const list = Array.from({ length: findings }, (_, i) => ({ file: files[i % files.length], line: 10 + i, title: prose(next, 8), body: prose(next, 200), severity: ['high', 'medium', 'low'][i % 3] }));
  return {
    head, reviewer: 'codex-local', files: [...files].sort(), findings, open: findings, list, verdicts: [],
    contracts: Array.from({ length: 6 }, () => prose(next, 30)), cross_notes: Array.from({ length: 6 }, () => prose(next, 30)), dropped: list.slice(0, 3),
  };
}

// A record shaped like a long split review: 17 passes, 12 of them slices of packings earlier fixes replaced, about
// 240 KB of JSON. `slices` is the head's packing: 4 slices, the first halved after it failed twice.
function oversizeRecord() {
  const next = rng(5970);
  const slices = ['apps/web', 'apps/api', 'packages/ui', 'packages/db'].map((key) => ({ key, files: Array.from({ length: 4 }, (_, i) => `${key}/src/f${i}.ts`) }));
  const halved = { [splitPasses('codex-local', slices)[0].id]: true };
  const state = { ...emptyState(5970, 'o/r'), revision: 41, halved, rounds: Array.from({ length: 5 }, (_, i) => ({ head: `h${i}`, at: '2026-11-01T00:00:00Z', open: 2, findings: [] })) };
  for (const pass of splitPasses('codex-local', slices, { halved })) {
    state.passes[pass.id] = pass.role === 'cross' ? { head: 'h4', reviewer: 'codex-local', files: null, findings: 1, open: 0, list: [], verdicts: [] } : sliceResult(next, pass.files, 'h4', 3);
  }
  // Twelve slices from packings no head makes any more: the halved slice before it was halved, and other keys.
  const dead = Array.from({ length: 12 }, (_, i) => ({ key: i === 0 ? slices[0].key : `apps/old${i}`, files: i === 0 ? slices[0].files : [`apps/old${i}/a.ts`, `apps/old${i}/b.ts`] }));
  for (const [i, pass] of splitPasses('codex-local', dead).filter((each) => each.role === 'slice').entries()) state.passes[pass.id] = sliceResult(next, pass.files, `h${i % 4}`, 6);
  return { state, slices };
}

test('prunePasses: a stale packing goes, the live one stays with its halves, another reviewer`s live slices and cross passes stay', () => {
  const slices = [{ key: 'src/a', files: ['src/a/1.js', 'src/a/2.js'] }, { key: 'src/b', files: ['src/b/1.js'] }];
  const halved = { [splitPasses('codex-local', slices)[0].id]: true };
  const live = splitPasses('codex-local', slices, { halved });
  const stale = splitPasses('codex-local', [{ key: 'src/a+src/b', files: ['src/a/1.js', 'src/b/1.js'] }])[0];
  const self = splitPasses('code-reviewer', slices)[1];
  const result = (files) => ({ head: 'h', files: files ? [...files].sort() : null, findings: 0, open: 0 });
  const state = { ...emptyState(7, 'o/r'), halved, passes: {} };
  for (const pass of live) state.passes[pass.id] = result(pass.files);
  state.passes[stale.id] = result(stale.files);
  state.passes[self.id] = result(self.files);
  // The same id over other files: a slice whose key now holds another set of files.
  const moved = splitPasses('code-reviewer', [{ key: 'src/a', files: ['src/a/9.js'] }])[0];
  state.passes[moved.id] = result(moved.files);
  state.passes['engine:codex-local'] = result(null);
  state.passes['agent:code-reviewer'] = result(null);

  prunePasses(state, slices);
  assert.deepEqual(Object.keys(state.passes).sort(), [...live.map((pass) => pass.id), self.id, 'engine:codex-local', 'agent:code-reviewer'].sort());
  assert.ok(live.some((pass) => pass.id.endsWith('.a')) && live.some((pass) => pass.id.endsWith('.b')), 'the halved slice is live as two halves');

  // A pass of the current plan stays whatever its id, such as a plan command's own partition named like a slice.
  const own = { ...emptyState(7, 'o/r'), passes: { [stale.id]: result(stale.files) } };
  assert.deepEqual(Object.keys(prunePasses(own, slices, new Set([stale.id])).passes), [stale.id]);

  const unsplit = { ...emptyState(7, 'o/r'), passes: { [stale.id]: result(stale.files) } };
  assert.deepEqual(Object.keys(prunePasses(unsplit, undefined).passes), [stale.id], 'a plan that is not split prunes nothing');
});

test('a record shaped like a long split review publishes under GitHub`s comment limit, with its record', () => {
  const { state, slices } = oversizeRecord();
  const json = JSON.stringify(state).length;
  assert.ok(json > 230_000, `the fixture is a large record (${json} characters)`);
  assert.ok(Buffer.from(JSON.stringify(state)).toString('base64').length > LIMIT, 'the old plain marker could never fit');
  prunePasses(state, slices);
  assert.equal(Object.keys(state.passes).length, 6, 'the live packing: 3 slices, the halved one as two halves, and the cross pass');
  const body = summaryBody(state, null, 'fix_required', OPEN);
  assert.ok(body.length < LIMIT, `${body.length} characters`);
  assert.equal(records(body), 1);
  assert.deepEqual(stateFromComment(body, 5970), { failures: {}, overrides: [], ...state });
});

test('a write says the record moved when its file is not the one its state was chosen beside, a posted copy`s included', (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-state-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, '.aidrian'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: 'state' } }));
  const project = projectAt(dir);
  const target = recordFile(project, 7, 'o/r');
  const comment = { id: 1, body: summaryBody({ ...emptyState(7, 'o/r'), revision: 12 }, null, 'x'), author_association: 'MEMBER' };
  const { openSync: open } = fs;
  const opening = (as) => {
    fs.openSync = as;
    syncBuiltinESMExports();
  };
  t.after(() => opening(open));
  // Whether a write says so, when another lands before read number `at` of a file that was not there.
  const moved = (at = 0) => {
    rmSync(target, { force: true });
    let reads = 0;
    opening((file, ...rest) => {
      if (file === target && (reads += 1) === at) {
        mkdirSync(path.dirname(target), { recursive: true });
        writeFileSync(target, JSON.stringify(emptyState(7, 'o/r')));
      }
      return open(file, ...rest);
    });
    const { state } = readRecord(project, 7, [comment], 'o/r');
    const before = reads;
    let said;
    writeLocalState(project, state, { repo: 'o/r', decide: (_taken, value) => (said = value) });
    return [said, before];
  };
  const [unmoved, reads] = moved();
  assert.equal(unmoved, false);
  assert.equal(reads, 1, 'absence is captured by the exact opening read, never a second snapshot read');
  for (let at = 2; at <= reads + 1; at += 1) assert.equal(moved(at)[0], true, `landed before read ${at}`);
});

test('a summary comment counts only when its author is an owner, a member, or a collaborator', (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-state-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, '.aidrian'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: 'state' } }));
  const project = projectAt(dir);
  const remote = { ...emptyState(7, 'o/r'), revision: 12 };
  const comment = (author_association, id = 1) => ({ id, body: summaryBody(remote, null, 'x'), author_association });
  for (const association of ['OWNER', 'MEMBER', 'COLLABORATOR']) {
    assert.equal(readRecord(project, 7, [comment(association)], 'o/r').state.revision, 12, association);
  }
  for (const association of ['NONE', 'CONTRIBUTOR', 'FIRST_TIME_CONTRIBUTOR', 'FIRST_TIMER', 'MANNEQUIN', undefined]) {
    assert.equal(readRecord(project, 7, [comment(association)], 'o/r').state.revision, 0, String(association));
    const held = { id: 1, author_association: association, body: ['<!-- aidrian-review-summary -->', '<!-- aidrian-review-state-held:9 -->'].join('\n') };
    assert.equal(readRecord(project, 7, [held], 'o/r').held, undefined, `${association}: a stranger cannot stop a review with a held marker`);
  }
  assert.equal(readRecord(project, 7, [comment('MEMBER'), { ...comment('NONE', 2), body: summaryBody({ ...remote, revision: 99 }, null, 'x') }], 'o/r').state.revision, 12, 'a later stranger hides nothing');

  const posted = [];
  const stranger = [comment('NONE')];
  assert.equal(publishState(remote, { comments: () => stranger, post: (body) => posted.push(body), edit: () => assert.fail('a stranger\'s comment is never edited') }, 'x'), null);
  assert.equal(posted.length, 1);
});

test('an old-marker comment still reads, and is rewritten in place with one compressed record and no old marker', () => {
  const state = { ...emptyState(7, 'o/r'), revision: 3, rounds: [{ head: 'abc1234' }] };
  const old = ['<!-- aidrian-review-summary -->', '### Review: fix_required', '', 'A citation shows the cited line exists.', `<!-- aidrian-review-state:${Buffer.from(JSON.stringify(state)).toString('base64')} -->`].join('\n');
  assert.equal(stateFromComment(old, 7).revision, 3);
  const comments = [{ id: 1, body: old, author_association: 'MEMBER' }];
  const error = publishState({ ...state, revision: 4 }, { comments: () => comments, post: () => assert.fail('the comment is edited'), edit: (id, body) => (comments[id - 1].body = body) }, 'x', OPEN);
  assert.equal(error, null);
  assert.equal(records(comments[0].body), 1);
  assert.match(comments[0].body, /aidrian-review-state-br:/u);
  assert.doesNotMatch(comments[0].body, /aidrian-review-state:/u);
  assert.equal(stateFromComment(comments[0].body, 7).revision, 4);
});

test('a body an older release wrote with both markers reads as the newer record, and the next write leaves one', () => {
  const at = (revision) => ({ ...emptyState(7, 'o/r'), revision, rounds: Array.from({ length: revision }, () => ({ head: 'abc1234' })) });
  // 0.22.1 rewrites a comment by dropping only its own plain marker and appending one: the compressed one stays.
  const ours = summaryBody(at(3), null, 'fix_required');
  const both = `${ours}\n<!-- aidrian-review-state:${Buffer.from(JSON.stringify(at(5))).toString('base64')} -->`;
  assert.equal(records(both), 2);
  assert.equal(stateFromComment(both, 7).revision, 5, 'the plain marker is newer');
  const reversed = summaryBody(at(6), null, 'x').replace(/\n<!-- aidrian-review-state-br/u, `\n<!-- aidrian-review-state:${Buffer.from(JSON.stringify(at(4))).toString('base64')} -->\n<!-- aidrian-review-state-br`);
  assert.equal(stateFromComment(reversed, 7).revision, 6, 'and the compressed one when it is newer');
  assert.equal(records(refreshSummary(both, at(6))), 1);
});

test('the held message names the Human`s way out when the writer is gone', () => {
  assert.match(heldMessage(7, 12), /revision 12 on the machine that wrote it/u);
  assert.match(heldMessage(7, 12), /the Human deletes the review summary comment of #7; the review then restarts from this machine's record, or from round 1 with none/u);
});

test('a record too large even compressed is held: the table, the held line and marker, and the record back once it fits', () => {
  const next = rng(1);
  const big = { ...emptyState(7, 'o/r'), revision: 9, passes: { 'engine:codex-local': { head: 'h', files: null, findings: 1, open: 1, list: [{ body: noise(next, 120_000) }] } } };
  const held = summaryBody(big, null, 'fix_required', OPEN);
  assert.ok(held.length < LIMIT);
  assert.equal(records(held), 1);
  assert.equal(heldRevision(held), 9);
  assert.equal(stateFromComment(held, 7), null);
  assert.ok(held.includes(HELD_LINE));
  assert.match(held, /\| engine:codex-local \| `h` \| 1 \| 1 \|/u, 'the table a person reads is still there');

  const comments = [{ id: 1, body: held, author_association: 'MEMBER' }];
  const io = { comments: () => comments, post: () => assert.fail('the comment is edited'), edit: (id, body) => (comments[id - 1].body = body) };
  assert.equal(publishState({ ...big, revision: 10 }, io, 'x', OPEN), null);
  assert.equal(heldRevision(comments[0].body), 10, 'still too large: held at the new revision');
  assert.equal(records(comments[0].body), 1);
  assert.equal(comments[0].body.split(HELD_LINE).length, 2, 'the held line once');

  const small = { ...big, revision: 11, passes: { 'engine:codex-local': { head: 'h', files: null, findings: 0, open: 0 } } };
  assert.equal(publishState(small, io, 'x', OPEN), null);
  assert.equal(heldRevision(comments[0].body), null);
  assert.ok(!comments[0].body.includes(HELD_LINE), 'the held line goes with the held marker');
  assert.equal(records(comments[0].body), 1);
  assert.equal(stateFromComment(comments[0].body, 7).revision, 11);
  assert.equal(refreshSummary(comments[0].body, small, OPEN), comments[0].body, 'a rewrite with the same record changes nothing');
});

test('readRecord: a held comment stops a machine whose record is missing or older, and the writer goes on', (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-state-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, '.aidrian'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: 'state' } }));
  const project = projectAt(dir);
  const comment = (revision) => [{ id: 1, body: ['<!-- aidrian-review-summary -->', '### Review: x', HELD_LINE, `<!-- aidrian-review-state-held:${revision} -->`].join('\n'), author_association: 'MEMBER' }];

  assert.deepEqual(readRecord(project, 7, comment(3), 'o/r'), { held: 3, why: 'size' }, 'no local record');
  const local = { ...emptyState(7, 'o/r'), revision: 1 };
  writeLocalState(project, local);
  assert.deepEqual(readRecord(project, 7, comment(3), 'o/r'), { held: 3, why: 'size' }, 'an older local record');
  assert.equal(readRecord(project, 7, comment(2), 'o/r').state.revision, 2, 'the machine that wrote the held record');
  assert.deepEqual(readRecord(project, 7, [], 'o/r').state.revision, 2);
  rmSync(path.join(dir, 'state'), { recursive: true, force: true });
  assert.deepEqual(readRecord(project, 7, [], 'o/r').state, emptyState(7, 'o/r'), 'no record anywhere: an empty one');
});

test('the visible summary is bounded: a 100,000-character visual reason is clipped, with the record or held', () => {
  const next = rng(2);
  const plan = { head: 'abcdef1234', depth: 'single', reasons: [`rule 1: ${'r'.repeat(5000)}`], engine: { name: 'codex-local', reason: 'e'.repeat(5000) }, flows: [] };
  for (const reason of [`capture failed: ${'x'.repeat(100_000)}`, `capture failed: ${noise(next, 100_000)}`]) {
    const state = { ...emptyState(7, 'o/r'), revision: 2, overrides: ['o'.repeat(5000)], visual: { head: 'abcdef1', status: 'failed', reason, error: 'y'.repeat(100_000), mode: 'none', visibility: 'PRIVATE' } };
    const body = summaryBody(state, plan, 'incomplete', OPEN);
    assert.ok(body.length < LIMIT, `${body.length} characters`);
    assert.equal(records(body), 1);
    // The final body is escaped (publish.mjs escapeLines): a mention in the noise gets its zero-width space.
    assert.ok(body.includes(`(${escapeLines([clip(reason)])[0]})`), 'the comment names the clipped reason');
    assert.ok(!body.includes(reason.slice(0, 301)));
  }
  const many = { ...plan, reasons: Array.from({ length: 1000 }, (_, i) => `plan command: reason ${i} ${noise(next, 400)}`) };
  const listed = summaryBody({ ...emptyState(7, 'o/r'), revision: 3 }, many, 'x');
  assert.ok(listed.length < LIMIT, `${listed.length} characters with 1,000 plan reasons`);
  assert.match(listed, /- plan command: reason 24 /u);
  assert.doesNotMatch(listed, /- plan command: reason 25 /u);
  assert.match(listed, /- and 975 more/u);
  const compressible = summaryBody({ ...emptyState(7, 'o/r'), visual: { head: 'a', status: 'failed', reason: 'x'.repeat(100_000), mode: 'none' } }, null, 'x', OPEN);
  assert.ok(stateFromComment(compressible, 7), 'a reason that compresses keeps the record');
  const incompressible = summaryBody({ ...emptyState(7, 'o/r'), visual: { head: 'a', status: 'failed', reason: noise(next, 100_000), mode: 'none' } }, null, 'x', OPEN);
  assert.equal(heldRevision(incompressible), 0, 'one that does not is held');
});

test('a non-member\'s repeated writes edit their own summary comment, which still supplies no record', (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-state-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, '.aidrian'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: 'state' } }));
  const project = projectAt(dir);
  const state = (revision) => ({ ...emptyState(7, 'o/r'), revision });
  const summary = (id, login, author_association, revision = 1) => ({ id, user: { login }, author_association, body: summaryBody(state(revision), null, 'x') });
  const io = (comments, viewer) => ({
    comments: () => comments,
    post: (body) => comments.push({ id: comments.length + 100, user: { login: 'fork' }, author_association: 'CONTRIBUTOR', body }),
    edit: (id, body) => (comments.find((comment) => comment.id === id).body = body),
    viewer,
  });

  const own = [];
  for (const revision of [1, 2, 3, 4]) assert.equal(publishState(state(revision), io(own, () => 'fork'), 'x'), null);
  assert.equal(own.length, 1, 'four writes leave one comment');
  assert.equal(stateFromComment(own[0].body, 7).revision, 4);
  assert.equal(readRecord(project, 7, own, 'o/r').state.revision, 0, 'it still supplies no record');

  // Someone else's summary comment is never edited, a member's or a stranger's, whichever came last.
  const mixed = [summary(1, 'fork', 'CONTRIBUTOR'), summary(2, 'mallory', 'NONE'), summary(3, 'maintainer', 'MEMBER', 12)];
  const others = [mixed[1].body, mixed[2].body];
  assert.equal(publishState(state(5), io(mixed, () => 'fork'), 'x'), null);
  assert.deepEqual([mixed.length, stateFromComment(mixed[0].body, 7).revision, mixed[1].body, mixed[2].body], [3, 5, ...others]);
  assert.equal(readRecord(project, 7, mixed, 'o/r').state.revision, 12, 'readers still take the member\'s');

  // A login that cannot be read posts a new comment, even with the user's own comment there.
  for (const viewer of [() => { throw new Error('HTTP 401'); }, () => null, () => '', undefined]) {
    const unknown = [summary(1, 'fork', 'CONTRIBUTOR')];
    const before = unknown[0].body;
    assert.equal(publishState(state(2), io(unknown, viewer), 'x'), null);
    assert.deepEqual([unknown.length, unknown[0].body], [2, before], String(viewer));
  }

  // A non-member with no comment of their own posts when GitHub refuses the member's; then edits their own. Other errors report.
  const refused = [summary(1, 'maintainer', 'MEMBER', 12)];
  const memberBody = refused[0].body;
  const refusing = { ...io(refused, () => 'fork'), edit: (id, body) => {
    if (id === 1) throw new Error('gh: Must have admin rights to Repository. (HTTP 403)');
    refused.find((comment) => comment.id === id).body = body;
  } };
  assert.equal(publishState(state(2), refusing, 'x'), null);
  assert.deepEqual([refused.length, refused[0].body], [2, memberBody]);
  assert.equal(publishState(state(3), refusing, 'x'), null);
  assert.deepEqual([refused.length, stateFromComment(refused[1].body, 7).revision], [2, 3]);
  const outage = [summary(1, 'maintainer', 'MEMBER')];
  assert.match(publishState(state(2), { ...io(outage, () => 'me'), edit: () => { throw new Error('HTTP 502'); } }, 'x'), /HTTP 502/u);
  assert.equal(outage.length, 1);
  const quoted = new Error('Command failed: gh api -f body=the bot said (HTTP 403)\ngh: Bad Gateway (HTTP 502)\n');
  assert.match(publishState(state(2), { ...io(outage, () => 'me'), edit: () => { throw quoted; } }, 'x'), /HTTP 502/u);
  assert.equal(outage.length, 1, 'a status the body only quotes posts nothing');

  // A member's write keeps the one comment readers take, and asks gh nothing with no non-member's summary comment there.
  const members = [summary(1, 'other-member', 'MEMBER')];
  assert.equal(publishState(state(2), io(members, () => assert.fail('no login is read')), 'x'), null);
  assert.deepEqual([members.length, stateFromComment(members[0].body, 7).revision], [1, 2]);
  const member = [summary(1, 'other-member', 'MEMBER'), summary(2, 'mallory', 'NONE')];
  assert.equal(publishState(state(2), io(member, () => 'me'), 'x'), null);
  assert.deepEqual([member.length, stateFromComment(member[0].body, 7).revision, stateFromComment(member[1].body, 7).revision], [2, 2, 1]);
});

// ---- The posted copy of the record (lib/review/publish.mjs postedCopy) ----

const S = 'SENTINEL-TEXT-7f3c';
// A second sentinel, token-shaped and within the config's name format: the shape alone lets it through.
const T = 'ghp_SENTINEL2abcdefghijk0123';
const ISO = '2026-11-11T10:00:00.000Z';
const CONTEXT = { home: homedir(), state: '', roots: [], terms: { hosts: [], accounts: [], variables: [] }, env: {} };
const checker = () => textChecker({ context: CONTEXT, words: [] });
// Each reading a write can make, with no reading at all, and the checks every write runs.
const NOT_PRIVATE = [
  ['PUBLIC', { visibility: 'PUBLIC', inside: true }],
  ['INTERNAL', { visibility: 'INTERNAL', inside: true }],
  ['a failed read', { visibility: null, inside: false }],
  ['no reading', undefined],
  ['PRIVATE from outside the team', { visibility: 'PRIVATE', inside: false }],
];
const PRIVATE_READING = { visibility: 'PRIVATE', inside: true };

// A checkout whose head tracks src/a.js and src/b.js, 40 lines each, as the path checks read them.
function checkout(t, salt = '') {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-copy-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => spawnSync('git', ['-c', 'commit.gpgsign=false', '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: dir, encoding: 'utf8' }).stdout.trim();
  git('init', '-q', '-b', 'main');
  mkdirSync(path.join(dir, 'src'));
  for (const file of ['src/a.js', 'src/b.js']) writeFileSync(path.join(dir, file), Array.from({ length: 40 }, (_, i) => `${i}${salt}\n`).join(''));
  git('add', '-A');
  git('commit', '-qm', 'base');
  return { root: dir, head: git('rev-parse', 'HEAD') };
}

// A record that holds every key the allowlist names and keys it leaves out, with S in every string a reviewer, a judge,
// the Human, or the author supplied, and T in a verdict's flow and invariant and in an attest's pass and reviewer. With
// `index`, it also holds the finding index the later slices write (indexEntries), and an extra round's drifting evidence
// that names its security finding.
function sentinelRecord(head, { index = false } = {}) {
  const finding = (id, over = {}) => ({ id, mint: `0000000${id.at(-1)}`, title: `${S} title`, body: `${S} body`, evidence: `${S} evidence`, file: 'src/a.js', line: 3, severity: 'medium', likelihood: 'plausible', affects: 'users', state: 'open', disposition: 'fix_now', extra_key: S, ...over });
  const pass = 'engine:codex-local';
  return {
    ...emptyState(7, 'o/r'), revision: 5, updatedAt: ISO, idCounter: 6, floored: true, unknown_key: S,
    planNote: { head, passes: { [pass]: { stage: 'independent', reviewer: 'codex-local', security: false }, 'agent:code-reviewer': { stage: 'local', reviewer: 'code-reviewer', security: false } }, pairs: [{ flow: 'booking', invariant: 'no-double' }] },
    rounds: [{ head, at: ISO, open: 1, findings: [finding('R1-1', { pass })] }],
    passes: {
      [pass]: {
        head, reviewer: 'codex-local', seconds: 3, findings: 3, open: 1, files: null, list: [finding('R1-1')],
        ruled: [finding('R1-2', { already_ruled: `${S} ruled`, from: 'residual', residual: `${S} residual`, ruled_id: 'R1-1', severity: 'low', line: 20 })],
        carried: [finding('R1-3', { already_ruled: `${S} carried`, from: 'residual', residual: `${S} residual`, ended: true, ruled_id: 'R1-1', severity: 'medium', line: 30 })],
        verdicts: [{ flow: 'booking', invariant: 'no-double', verdict: 'holds', evidence: `${S} evidence`, reason: `${S} reason` }, { flow: T, invariant: T, verdict: 'holds', evidence: 'src/a.js:1' }],
        contracts: [`${S} contract`], cross_notes: [`${S} note`], dropped: [`${S} dropped`],
      },
      [T]: { head, reviewer: T, findings: 0, open: 0, verdicts: [] },
      'agent:code-reviewer': { head, reviewer: T, findings: 0, open: 0, verdicts: [] },
    },
    dispatched: { 'agent:code-reviewer': { head, files: null, stage: 'local', security: false } },
    signoffs: { booking: { head, at: ISO, by: `${S} signer` } },
    overrides: [`${S} override`, 'round 2 ran the independent stage first'],
    overrulings: [{ flow: 'booking', invariant: 'no-double', head, at: ISO, by: `${S} person`, reason: `${S} reason` }],
    acceptances: [{ flow: 'booking', invariant: 'no-double', head, at: ISO, by: `${S} person`, reason: `${S} reason`, kind: 'comment', evidence: 'https://github.com/o/r/pull/7#issuecomment-1' }],
    outside: { head, approvals: [{ flow: 'booking', invariant: 'no-double', login: 'amy-designer', url: 'https://github.com/o/r/pull/7#pullrequestreview-1', at: ISO }], acceptances: [{ flow: 'booking', invariant: 'no-double', head, at: ISO, by: `${S} person`, reason: `${S} reason`, evidence: 'https://github.com/o/r/pull/7#issuecomment-1', kind: 'comment' }] },
    failures: { [`${head}:${pass}`]: 1 },
    outcome: { status: 'fix_required', head, at: ISO, reason: `${S} outcome`, reasons: [`${S} plan reason`] },
    pending: [{ id: '123-0123abcd', kind: 'review', head, at: ISO, by: `${S} asker`, answered: { at: ISO, head, by: `${S} answerer` } }],
    invariants: { head, items: [{ flow: 'booking', invariant: 'no-double', state: 'unverified' }] },
    visual: { head, status: 'failed', mode: 'none', visibility: 'PRIVATE', reason: `${S} visual`, error: `${S} error`, captured: 0, of: 1 },
    quotaStops: [{ head, stage: 'independent', reviewer: 'codex-local', passes: [pass], reason: `${S} quota`, at: ISO, choice: 'human', chosen_at: ISO, signoff: { by: `${S} signer`, at: ISO } }],
    // A verdict that named a judge carries that judge's agent id beside the name; no copy keeps the id, so the copies
    // below are what a machine adopting this record would have of who ruled it.
    waivers: [{ head, kind: 'round_cap', verdict: 'waive', reason: `${S} waiver`, judge: 'code-reviewer', judge_id: `${S} judge`, at: ISO }],
    delegations: [{ head, kind: 'round_cap', answer: 'delegate', issue: 'o/r#9', url: 'https://github.com/o/r/issues/9', by: `${S} person`, session: `${S} session`, at: ISO }],
    extensions: [{
      source: 'plan', round: 2, head, at: ISO, status: 'granted', by: 'human', reasons: [`${S} extension`], red_flags: [`looping: ${S}`],
      judge: { verdict: 'extend', reason: `${S} judge`, head, at: ISO }, human: { answer: 'approve', by: `${S} human`, session: `${S} session`, at: ISO },
      signals: { converging: true, looping: true, drifting: null, bloating: null, unknown: [], evidence: { looping: [{ round: 2, earlier_round: 1, id: 'R1-1', file: 'src/a.js', line: 3, title: `${S} title`, match: 'place' }], ...(index ? { drifting: [{ round: 2, earlier_round: 1, id: 'R1-5', file: 'src/b.js', line: 11, match: 'id' }] } : {}) } },
    }],
    ...(index ? { idCounter: 9, index: indexEntries(head) } : {}),
  };
}

// The finding index as S1b, S3, and S4 write it, with S and T in every key they add: an open entry (R1-1, the control,
// which keeps its place), an accepted one, a fixed one, a high security finding closed and replied to (R1-4) and its
// medium twin, open, one line on (R1-5), and an entry under a key named S. Each has its own title and alias, so the twin
// rule ties only the pair it should. Every thread key is there, beside one the allowlist does not name.
function indexEntries(head) {
  const pass = 'engine:codex-local';
  const thread = (base) => ({ reviewId: base, commentId: base + 1, fallbackId: base + 2, replyId: base + 3, replied: true, resolved: true, note: S, [T]: 1 });
  const entry = (id, title, over = {}) => {
    const n = Number(id.split('-')[1]);
    return {
      id, mint: `0000000${n}`, title: `${S} ${title}`, file: 'src/a.js', line: 3, severity: 'medium', likelihood: 'plausible', affects: 'users', state: 'open',
      disposition: 'fix_now', pass, stage: 'independent', reviewer: `${S} reviewer`, seen: head, placed: head, aliases: [`R2-${n}`, `${S} alias`, T],
      thread: thread(100 * n), extra_key: S, ...over,
    };
  };
  return {
    'R1-1': entry('R1-1', 'title'),
    'R1-2': entry('R1-2', 'title', { state: 'accepted', disposition: 'acceptable_as_is', accepted_by: 'late-round', severity: 'low', line: 20 }),
    'R1-6': entry('R1-6', 'a closed one', { state: 'fixed', closed_in: { from: head, to: head }, line: 36 }),
    'R1-4': entry('R1-4', 'the key leaks', { severity: 'high', file: 'src/b.js', line: 10, state: 'fixed', closed_in: { from: head, to: head } }),
    'R1-5': entry('R1-5', 'another wording entirely', { file: 'src/b.js', line: 11 }),
    [S]: entry('R1-7', 'under a key of its own', { line: 38 }),
  };
}
const plan = (head) => ({ head, depth: 'single', reasons: ['rule 1: single'], engine: { name: 'codex-local', reason: 'auto' }, flows: [{ id: 'booking', signed: false, humanSigned: false, signoff: 'reviewer' }] });
// Every way a write ends in withRecord: the step's fresh summary, and every other writer's edit of the earlier body.
function writes(state, head, post, options = {}) {
  const earlier = summaryBody(sentinelRecord(head, options), plan(head), 'fix_required', { reading: PRIVATE_READING, checker: { allows: () => true }, publish: post.publish });
  const comments = [{ id: 1, body: earlier, author_association: 'MEMBER' }];
  assert.equal(publishState(state, { comments: () => comments, post: () => assert.fail('the comment is edited'), edit: (id, body) => (comments[id - 1].body = body) }, 'x', post), null);
  return [['the step`s summary', summaryBody(state, plan(head), 'fix_required', post)], ['an edit of an earlier body that held the text', comments[0].body], ['a new comment', summaryBody(state, null, 'x', post)]];
}

// The posted copy's checks, over the record with no index and with every key the five slices write, the findings
// table off and on under both publicSecurity values.
const SENTINEL_CASES = [
  ['no index', {}, undefined],
  ...['counts', 'full'].map((publicSecurity) => [`the finding index, findings table on, publicSecurity ${publicSecurity}`, { index: true }, { summary: 'findings', publicSecurity }]),
];

test('the posted copy: on any reading but PRIVATE from inside the team, no free text, no unlisted key, and no name the plan does not define', (t) => {
  const { root, head } = checkout(t);
  for (const [variant, options, publish] of SENTINEL_CASES) {
    for (const [label, reading] of NOT_PRIVATE) {
      const state = sentinelRecord(head, options);
      const base = publish ? { publish, compareUrl: () => `https://github.com/o/r/compare/${head}...${head}` } : {};
      const post = reading === undefined ? base : { ...base, reading, checker: checker(), root, names: [] };
      for (const [how, body] of writes(state, head, post, options)) {
        const at = `${variant}, ${label}, ${how}`;
        const record = stateFromComment(body, 7);
        const visible = body.split('\n').filter((line) => !line.startsWith('<!-- aidrian-review-state')).join('\n');
        for (const [name, value] of [['S', S], ['T', T]]) {
          assert.ok(!visible.includes(value), `${at}: ${name} in the visible body`);
          assert.ok(!JSON.stringify(record).includes(value), `${at}: ${name} in the decoded record`);
        }
        assert.ok(!/unknown_key|extra_key|"note"/u.test(JSON.stringify(record)), `${at}: a key the allowlist does not name`);
        assert.equal(record.revision, 5, `${at}: the engine keys are there`);
        assert.match(visible, /round_cap on `[0-9a-f]{7}`: waive by code-reviewer \(an audit entry/u, `${at}: the waiver line keeps kind, head, verdict, and judge`);
        assert.match(visible, /- round 2 on `[0-9a-f]{7}`: granted by the Human \(an audit entry, not proof\) \(over red flags: looping\)/u, `${at}: the extra rounds line`);
        assert.deepEqual(record.delegations, [{ head, kind: 'round_cap', answer: 'delegate', issue: 'o/r#9', url: 'https://github.com/o/r/issues/9', at: ISO }], `${at}: a delegation keeps its listed keys, never who recorded it or in which session`);
        assert.ok(visible.includes(`**Round limit, left to the session:**\n- \`${head.slice(0, 7)}\`: the Human left the ship decision to the session; findings filed as o/r#9 (https://github.com/o/r/issues/9) (an audit entry, not proof)`), `${at}: the delegation line`);
        if (!options.index) continue;
        // The well-formed values of the keys the later slices added are posted, and nothing else of them.
        assert.deepEqual(record.index['R1-1'].thread, { reviewId: 100, commentId: 101, fallbackId: 102, replyId: 103, replied: true, resolved: true }, `${at}: the thread keeps its ids and marks alone`);
        assert.deepEqual(record.index['R1-1'].aliases, ['R2-1'], `${at}: an alias that is a finding id alone`);
        assert.equal(record.index['R1-5'].security, true, `${at}: the twin of a security finding posts its mark`);
        assert.equal(record.index['R1-6'].title, undefined, `${at}: a closed entry posts no title`);
        if (how !== 'a new comment') assert.ok(visible.includes('**Findings:**'), `${at}: the findings table is on`);
        if (publish.publicSecurity === 'counts') {
          assert.ok(!JSON.stringify(record).includes('src/b.js') && !visible.includes('src/b.js'), `${at}: a security finding and its twin post no place, in the index, the table, or the drifting evidence`);
          if (reading?.visibility === 'PUBLIC') assert.equal(record.index['R1-1'].file, 'src/a.js', `${at}: the control keeps its place`);
        }
      }
    }
  }
});

test('the posted copy: a value of the wrong shape is left out, and the local record keeps everything', (t) => {
  const { root, head } = checkout(t);
  const state = sentinelRecord(head);
  state.rounds.push({ head: 'not-a-sha', at: 'yesterday', open: -1 });
  state.waivers.push({ head, kind: 'round_cap', verdict: 'maybe', judge: 'code-reviewer', judge_id: 'judge-1', at: ISO });
  const { copy, withheld } = postedCopy(state, { reading: { visibility: 'PUBLIC', inside: true }, checker: checker(), root, names: [] });
  assert.deepEqual(copy.rounds[1], {}, 'a head that is no SHA, a date that is none, a negative count');
  assert.deepEqual(copy.waivers[1], { head, kind: 'round_cap', judge: 'code-reviewer', at: ISO });
  assert.ok(withheld > 10, 'each left-out value is counted');
  assert.equal(state.passes['engine:codex-local'].list[0].title, `${S} title`, 'the local record is untouched');
});

test('the posted copy: names by value, from the plan note, the config, and the engine; a record with no note keeps none', (t) => {
  const { root, head } = checkout(t);
  const state = sentinelRecord(head);
  const { copy } = postedCopy(state, { reading: { visibility: 'PUBLIC', inside: true }, checker: checker(), root, names: [] });
  assert.deepEqual(Object.keys(copy.passes).sort(), ['agent:code-reviewer', 'engine:codex-local'], 'a pass the note does not hold is counted');
  assert.equal(copy.passes['agent:code-reviewer'].reviewer, undefined, 'a reviewer the note, the config, and the engine do not name');
  assert.deepEqual(copy.passes['engine:codex-local'].verdicts, [{ flow: 'booking', invariant: 'no-double', verdict: 'holds' }], 'a pair the note does not hold is counted');
  const named = postedCopy(state, { reading: { visibility: 'PUBLIC', inside: true }, checker: checker(), root, names: [T] }).copy;
  assert.equal(named.passes['agent:code-reviewer'].reviewer, undefined, 'a config name that is token-shaped still fails the always-on check');
  delete state.planNote;
  const bare = postedCopy(state, { reading: { visibility: 'PUBLIC', inside: true }, checker: checker(), root, names: ['codex-local'] }).copy;
  // The judge of a verdict is a name too: with no note to define it, the marker alone stands for it, which names nobody
  // and still says a judge ruled, as a judge's ruling `by` does (publish.mjs judgeName).
  assert.deepEqual([bare.passes, bare.waivers[0].judge, bare.overrides], [{}, JUDGE_RULING, []], 'no note: no pass, no reviewer, no stage, and no judge named');
});

test('the posted copy on a private repository from inside the team: the text is there, less every string a check withholds', (t) => {
  const { root, head } = checkout(t);
  // With the finding index: T in a thread key, an alias, and the index is withheld; the well-formed values stay.
  for (const publicSecurity of ['counts', 'full']) {
    const post = { reading: PRIVATE_READING, checker: checker(), root, names: [], publish: { summary: 'findings', publicSecurity } };
    for (const [how, body] of writes(sentinelRecord(head, { index: true }), head, post, { index: true })) {
      const record = stateFromComment(body, 7);
      assert.ok(!JSON.stringify(record).includes(T) && !body.includes(T), `${publicSecurity}, ${how}: T withheld`);
      assert.ok(JSON.stringify(record).includes(S), `${publicSecurity}, ${how}: the free text is posted on a private repository`);
      assert.deepEqual(record.index['R1-1'].aliases.filter((each) => !each.includes(S)), ['R2-1'], `${publicSecurity}, ${how}: the alias that is an id stays`);
      assert.equal(record.index['R1-1'].thread.replyId, 103, `${publicSecurity}, ${how}: the thread ids stay`);
    }
  }
  const state = sentinelRecord(head);
  const local = `${homedir()}/notes/secret.txt`;
  const token = 'ghp_abcdefghijklmnopqrstuvwxyz0123';
  const pass = state.passes['engine:codex-local'];
  pass.verdicts[0].evidence = `${local} and ${token}`;
  pass.contracts.push(token);
  pass.cross_notes.push(local);
  pass.dropped.push(token);
  state.waivers[0].reason = local;
  state.extensions[0].human.by = token;
  state.extensions[0].judge.reason = local;
  state.overrides.push(`${token} overruled`);
  for (const [how, body] of writes(state, head, { reading: PRIVATE_READING, checker: checker(), root, names: [] })) {
    const text = body.split('\n').filter((line) => !line.startsWith('<!-- aidrian-review-state')).join('\n') + JSON.stringify(stateFromComment(body, 7));
    assert.ok(text.includes(S), `${how}: the free text is posted on a private repository`);
    for (const value of [T, token, local, homedir()]) assert.ok(!text.includes(value), `${how}: ${value.slice(0, 12)} is withheld`);
  }
});

test('the posted copy: a security finding, a finding with no id, and one of a pass the note does not hold post no file or line', (t) => {
  const { root, head } = checkout(t);
  const base = () => {
    const state = sentinelRecord(head);
    state.passes['engine:codex-local'].list = [
      { id: 'R1-1', mint: '00000001', title: 'a', file: 'src/a.js', line: 3, severity: 'medium' },
      { id: 'R1-4', mint: '00000004', title: 'b', file: 'src/b.js', line: 30, severity: 'high' },
      { title: 'c', file: 'src/b.js', line: 10, severity: 'medium' },
    ];
    state.passes['agent:old'] = { head, reviewer: 'code-reviewer', findings: 1, open: 1, list: [{ id: 'R1-5', mint: '00000005', title: 'd', file: 'src/a.js', line: 25, severity: 'low' }] };
    state.dispatched['agent:old'] = { head, files: null };
    state.rounds = [];
    state.extensions = [];
    return state;
  };
  const places = (state) => postedCopy(state, { reading: { visibility: 'PUBLIC', inside: true }, checker: checker(), root, names: [] }).copy;
  const copy = places(base());
  assert.deepEqual(copy.passes['engine:codex-local'].list.map((each) => [each.id ?? null, each.file ?? null, each.line ?? null, each.security ?? false]),
    [['R1-1', 'src/a.js', 3, false], ['R1-4', null, null, true], [null, null, null, true]], 'an exec finding keeps its place on a head whose plan does not require the security reviewer');
  assert.deepEqual([copy.passes['agent:old'].list[0].file, copy.passes['agent:old'].list[0].security], [undefined, true], 'a pass with neither a plan-note entry nor a security flag of its own');
  const flagged = base();
  flagged.planNote.passes['engine:codex-local'].security = true;
  assert.equal(places(flagged).passes['engine:codex-local'].list[0].file, undefined, 'on a head whose plan requires the security reviewer, the exec finding loses it');
  // A writer whose checkout lacks the entry's head posts no file or line.
  const elsewhere = checkout(t, ' elsewhere');
  const away = postedCopy(base(), { reading: { visibility: 'PUBLIC', inside: true }, checker: checker(), root: elsewhere.root, names: [] }).copy;
  assert.equal(away.passes['engine:codex-local'].list[0].file, undefined);
  assert.equal(postedCopy(base(), { reading: { visibility: 'PUBLIC', inside: true }, checker: checker(), names: [] }).copy.passes['engine:codex-local'].list[0].file, undefined, 'no checkout, no path check');
});

test('the posted copy: twins of a security finding post no place, in their own entries or in a looping evidence entry (K1)', (t) => {
  const { root, head } = checkout(t);
  const state = sentinelRecord(head);
  const slice = 'slice:codex-local:0123456789';
  state.planNote.passes[slice] = { stage: 'independent', reviewer: 'codex-local', security: false };
  state.planNote.passes['cross:codex-local'] = { stage: 'independent', reviewer: 'codex-local', security: false };
  state.passes = {
    'engine:codex-local': { head, reviewer: 'codex-local', findings: 1, open: 1, list: [{ id: 'R3-7', mint: '00000007', title: 'Late repeat', file: 'src/b.js', line: 12, severity: 'medium' }] },
    [slice]: { head, reviewer: 'codex-local', findings: 2, open: 2, list: [
      { id: 'R3-8', mint: '00000008', title: 'Refund total unchecked', file: 'src/a.js', line: 10, severity: 'high' },
      { id: 'R3-9', mint: '00000009', title: 'Place twin', file: 'src/a.js', line: 12, severity: 'medium' },
    ] },
    'cross:codex-local': { head, reviewer: 'codex-local', findings: 1, open: 1, list: [{ id: 'R3-10', mint: '00000010', title: 'refund TOTAL unchecked!', file: 'src/b.js', line: 35, severity: 'medium' }] },
  };
  // Round 1's high finding, which no pass's list holds any longer, and its medium report in round 3.
  state.rounds = [{ head, at: ISO, findings: [{ id: 'R1-1', mint: '00000001', title: 'Old high', file: 'src/b.js', line: 13, severity: 'high', pass: 'engine:codex-local' }] }, { head, at: ISO, findings: [] }, { head, at: ISO, findings: [{ id: 'R3-7', mint: '00000007', title: 'Late repeat', file: 'src/b.js', line: 12, severity: 'medium', pass: 'engine:codex-local' }] }];
  state.extensions[0].signals.evidence = { looping: [{ round: 3, earlier_round: 1, id: 'R3-7', file: 'src/b.js', line: 12, match: 'place' }, { round: 3, earlier_round: 1, file: 'src/a.js', line: 1, match: 'title' }, { round: 3, earlier_round: 1, id: 'R9-9', file: 'src/a.js', line: 2, match: 'place' }], drifting: [{ round: 3, id: 'R3-10', file: 'src/b.js', line: 35 }] };
  for (const [label, reading] of NOT_PRIVATE.filter(([, each]) => each)) {
    const { copy } = postedCopy(state, { reading, checker: checker(), root, names: [] });
    const all = [...Object.values(copy.passes).flatMap((result) => result.list), ...copy.rounds.flatMap((round) => round.findings)];
    assert.ok(all.every((each) => each.file === undefined && each.line === undefined && each.security === true), `${label}: ${JSON.stringify(all)}`);
    assert.equal(copy.extensions[0].signals.evidence.looping, undefined, `${label}: no looping entry posts`);
    assert.equal(copy.extensions[0].signals.evidence.drifting[0].file, undefined, `${label}: nor in a drifting one`);
    // The security findings' file, which no pass's file list names, is nowhere in what any write posts (J1).
    for (const [how, body] of writes(state, head, { reading, checker: checker(), root, names: [] })) assert.ok(!body.includes('src/b.js') && !JSON.stringify(stateFromComment(body, 7)).includes('src/b.js'), `${label}, ${how}`);
  }
  // A twin finding no security finding ties keeps its place.
  const plain = sentinelRecord(head);
  plain.rounds = [];
  plain.extensions[0].signals.evidence.looping[0].id = 'R1-1';
  const kept = postedCopy(plain, { reading: { visibility: 'PUBLIC', inside: true }, checker: checker(), root, names: [] }).copy;
  assert.equal(kept.passes['engine:codex-local'].list[0].file, 'src/a.js');
});

test('a copy that is not private posts no looping entry, only the signal and a count; a private copy keeps each whole (R2-7 of pull request 1512)', (t) => {
  const { root, head } = checkout(t);
  const pass = 'engine:codex-local';
  const body = 'The refund handler trusts the client total before charging, so a crafted request settles a larger amount than the basket holds.';
  // The earlier finding, a security one, reworded at a moved line in the later round: the pair the body match ties.
  const state = sentinelRecord(head);
  const second = { id: 'R2-4', mint: '00000004', title: 'Reader binds early', body, file: 'src/a.js', line: 35, severity: 'medium' };
  state.passes[pass].list = [second];
  state.rounds = [
    { head, at: ISO, open: 1, findings: [{ id: 'R1-1', mint: '00000001', title: 'Refund total unchecked', excerpt: body, file: 'src/a.js', line: 5, pass, severity: 'high', security: true }] },
    { head, at: ISO, open: 1, findings: [{ ...second, excerpt: body, pass }] },
  ];
  const loops = [{ round: 2, earlier_round: 1, id: 'R2-4', file: 'src/a.js', line: 35, match: 'body' }, { round: 2, earlier_round: 1, file: 'src/a.js', line: 35, match: 'place' }];
  state.extensions[0].signals.evidence = { looping: loops };
  const post = (reading, record = state) => postedCopy(record, { reading, checker: checker(), root, names: [] });
  for (const [label, reading] of NOT_PRIVATE.filter(([, each]) => each)) {
    const { copy, withheld } = post(reading);
    assert.equal(copy.extensions[0].signals.looping, true, `${label}: the signal posts`);
    assert.equal(copy.extensions[0].signals.evidence.looping, undefined, `${label}: no entry names a round, an earlier round, or a match`);
    const none = structuredClone(state);
    none.extensions[0].signals.evidence.looping = [];
    assert.equal(withheld - post(reading, none).withheld, loops.length, `${label}: each entry counted as withheld`);
  }
  assert.deepEqual(post({ visibility: 'PRIVATE', inside: true }).copy.extensions[0].signals.evidence.looping, loops, 'a private copy keeps every entry');
});

test('a machine that builds on a higher-revision posted copy keeps every field the projection withheld, and a restarted record gets none', (t) => {
  const { root, head } = checkout(t);
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-fill-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, '.aidrian'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: 'state' } }));
  const project = projectAt(dir);
  const local = sentinelRecord(head);
  local.passes['engine:codex-local'].list[0].severity = 'high';
  local.passes['engine:codex-local'].list[0].security = true;
  writeLocalState(project, local);
  const mine = readLocalState(project, 7);
  const posted = summaryBody({ ...mine, revision: mine.revision + 1 }, null, 'x', { reading: { visibility: 'PUBLIC', inside: true }, checker: checker(), root, names: [] });
  const adopted = readRecord(project, 7, [{ id: 1, body: posted, author_association: 'MEMBER' }], 'o/r').state;
  assert.equal(adopted.revision, mine.revision + 1, 'the posted copy is the newer record');
  const [first] = adopted.passes['engine:codex-local'].list;
  assert.deepEqual([first.title, first.body, first.evidence, first.file, first.line, first.security], [`${S} title`, `${S} body`, `${S} evidence`, 'src/a.js', 3, true], 'a security finding`s text, place, and mark');
  assert.equal(adopted.passes['engine:codex-local'].ruled[0].residual, `${S} residual`);
  assert.equal(adopted.waivers[0].reason, `${S} waiver`, 'a string outside a finding, by its entry`s key');
  assert.equal(adopted.extensions[0].human.by, `${S} human`);
  assert.deepEqual([adopted.delegations[0].by, adopted.delegations[0].session], [`${S} person`, `${S} session`], 'a delegation`s withheld fields, by its head, kind, and time');
  assert.equal(adopted.extensions[0].signals.evidence.looping, undefined, 'no looping entry comes back from this machine`s record (R3-8)');
  assert.equal(adopted.extensions[0].signals.looping, true, 'the signal stays');
  assert.equal(untextedBlocking(adopted), null);
  // A newer private check of the same extension that cleared its loops keeps them cleared (R4-12).
  const cleared = structuredClone(mine);
  cleared.revision = mine.revision + 1;
  cleared.extensions[0].signals.looping = false;
  cleared.extensions[0].signals.evidence.looping = [];
  const privateBody = summaryBody(cleared, null, 'x', { reading: { visibility: 'PRIVATE', inside: true }, checker: checker(), root, names: [] });
  const recheck = readRecord(project, 7, [{ id: 1, body: privateBody, author_association: 'MEMBER' }], 'o/r').state;
  assert.deepEqual([recheck.extensions[0].signals.looping, recheck.extensions[0].signals.evidence.looping], [false, []], 'no loop comes back from this machine`s record');

  // A restarted record reuses the id: other mint marks, another waiver time.
  const restarted = sentinelRecord(head);
  restarted.revision = 50;
  for (const each of [...restarted.passes['engine:codex-local'].list, ...restarted.passes['engine:codex-local'].ruled]) each.mint = 'ffffffff';
  restarted.waivers[0].at = '2026-11-12T10:00:00.000Z';
  const other = summaryBody(restarted, null, 'x', { reading: { visibility: 'PUBLIC', inside: true }, checker: checker(), root, names: [] });
  const taken = readRecord(project, 7, [{ id: 1, body: other, author_association: 'MEMBER' }], 'o/r').state;
  // The posted copy's own waiver, by its time: merged entries are kept in time order, so this machine's earlier one is first.
  const theirs = taken.waivers.find((each) => each.at === restarted.waivers[0].at);
  assert.deepEqual([taken.passes['engine:codex-local'].list[0].title, taken.passes['engine:codex-local'].list[0].file, theirs.reason], [undefined, 'src/a.js', undefined], 'none of this machine`s text, for a finding and for a waiver`s reason');
  assert.equal(untextedBlocking(taken), 'R1-1', 'an open, blocking finding with no text');
});

test('two machines that mint one id for different findings: the adopted one gets none of this machine`s text, file, or line', (t) => {
  const { root, head } = checkout(t);
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-mint-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, '.aidrian'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: 'state' } }));
  const project = projectAt(dir);
  // This machine's attest minted R1-1 for its finding.
  const local = { ...emptyState(7, 'o/r'), revision: 2, rounds: [{ head, at: ISO }], passes: { 'agent:code-reviewer': { head, reviewer: 'code-reviewer', findings: 1, open: 1, list: [{ id: 'R1-1', mint: 'aaaaaaaa', title: 'Mine', body: 'mine', file: 'src/b.js', line: 7, severity: 'high', state: 'open', disposition: 'fix_now', security: true }] } } };
  writeLocalState(project, local);
  // Another machine's step minted R1-1 for a different finding, and posted its copy on a public repository.
  const theirs = { ...emptyState(7, 'o/r'), revision: 9, rounds: [{ head, at: ISO }], planNote: { head, passes: { 'agent:code-reviewer': { stage: 'local', reviewer: 'code-reviewer', security: false } }, pairs: [] }, passes: { 'agent:code-reviewer': { head, reviewer: 'code-reviewer', findings: 1, open: 1, list: [{ id: 'R1-1', mint: 'bbbbbbbb', title: 'Theirs', body: 'theirs', severity: 'high', state: 'open', disposition: 'fix_now' }] } } };
  for (const mark of ['bbbbbbbb', undefined]) {
    theirs.passes['agent:code-reviewer'].list[0].mint = mark;
    const body = summaryBody(theirs, null, 'x', { reading: { visibility: 'PUBLIC', inside: true }, checker: checker(), root, names: [] });
    const adopted = readRecord(project, 7, [{ id: 1, body, author_association: 'MEMBER' }], 'o/r').state;
    const [finding] = adopted.passes['agent:code-reviewer'].list;
    assert.deepEqual([finding.title, finding.body, finding.file, finding.line], [undefined, undefined, undefined, undefined], String(mark));
    assert.equal(untextedBlocking(adopted), 'R1-1', `${mark}: an entry with no text, which stops the step`);
  }
});

test('a machine that adopts a copy ties its own closed high finding`s twin, and its next write posts the mark (L1)', (t) => {
  const { root, head } = checkout(t);
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-twin-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, '.aidrian'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: 'state' } }));
  const project = projectAt(dir);
  const note = { head, passes: { 'engine:codex-local': { stage: 'independent', reviewer: 'codex-local', security: false } }, pairs: [] };
  const high = { id: 'R1-1', mint: '11111111', title: 'Refund total unchecked', file: 'src/a.js', line: 10, severity: 'high', security: true, pass: 'engine:codex-local' };
  // This machine's record: round 1's high finding, closed, which no pass lists any longer.
  writeLocalState(project, { ...emptyState(7, 'o/r'), planNote: note, rounds: [{ head, at: ISO, findings: [high] }], passes: { 'engine:codex-local': { head, reviewer: 'codex-local', findings: 0, open: 0, list: [] } } });
  const mine = readLocalState(project, 7);
  // Another machine built on the copy (no place for the high finding) and recorded a medium finding at its place.
  const medium = { id: 'R2-2', mint: '22222222', title: 'Another wording', file: 'src/a.js', line: 11, severity: 'medium', state: 'open', disposition: 'fix_now' };
  const theirs = { ...mine, revision: mine.revision + 3, rounds: [{ head, at: ISO, findings: [{ ...high, file: undefined, line: undefined }] }, { head, at: ISO, findings: [] }], passes: { 'engine:codex-local': { head, reviewer: 'codex-local', findings: 1, open: 1, list: [medium] } } };
  delete theirs.rounds[0].findings[0].file;
  delete theirs.rounds[0].findings[0].line;
  // Its finding index came from the copy too, which holds no place for a security finding.
  theirs.index = JSON.parse(JSON.stringify(mine.index));
  delete theirs.index['R1-1'].file;
  delete theirs.index['R1-1'].line;
  const posted = summaryBody(theirs, null, 'x', { reading: { visibility: 'PUBLIC', inside: true }, checker: checker(), root, names: [] });
  assert.equal(stateFromComment(posted, 7).passes['engine:codex-local'].list[0].file, 'src/a.js', 'the other machine could tie nothing: it held no place for the high finding');
  const adopted = readRecord(project, 7, [{ id: 1, body: posted, author_association: 'MEMBER' }], 'o/r').state;
  writeLocalState(project, adopted);
  const next = stateFromComment(summaryBody(adopted, null, 'x', { reading: { visibility: 'PUBLIC', inside: true }, checker: checker(), root, names: [] }), 7);
  const [twin] = next.passes['engine:codex-local'].list;
  assert.deepEqual([twin.id, twin.security, twin.file, twin.line], ['R2-2', true, undefined, undefined], 'the mark is stored and posted, and the place withheld');
  assert.equal(readLocalState(project, 7).passes['engine:codex-local'].list[0].security, true, 'stored in the local record');
});

test('a read that merges an old-name record holding a security twin ties the twin, and the body-accepted finding blocks', (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-absorb-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, '.aidrian'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: 'state' } }));
  const project = projectAt(dir);
  const head = 'c'.repeat(40);
  const tile = { title: 'Tiles below the touch target', file: 'src/app.js', severity: 'medium', likelihood: 'routine', affects: 'operators', cost: 'bounded', disposition: 'fix_now' };
  // The repository's own file: a medium fix_now a residual line of the body accepted.
  const ux = { head, reviewer: 'codex-local', itemized: true, findings: 1, open: 0, list: [{ id: 'R1-1', mint: '00000001', ...tile, state: 'accepted', accepted_by: 'residual' }] };
  writeLocalState(project, { ...emptyState(7, 'o/r'), idCounter: 2, rounds: [{ head, at: ISO }], passes: { 'agent:ux': ux } }, { repo: 'o/r' });
  const own = readLocalState(project, 7, 'o/r');
  assert.deepEqual([own.passes['agent:ux'].open, own.passes['agent:ux'].list[0].security], [0, undefined], 'alone, nothing marks it');
  // A newer record under the old name, which a session on an older plugin wrote, holding its security twin.
  const twin = { id: 'R1-2', mint: '00000002', ...tile, state: 'fixed', security: true };
  const old = { ...own, revision: own.revision + 4, passes: { ...own.passes, 'agent:security': { head, reviewer: 'security-reviewer', itemized: true, findings: 1, open: 0, list: [twin] } } };
  writeFileSync(recordFile(project, 7, null), `${JSON.stringify(old, null, 2)}\n`);
  const merged = readLocalState(project, 7, 'o/r');
  assert.ok(merged.passes['agent:security'], 'the reader merged the old-name record');
  const [finding] = merged.passes['agent:ux'].list;
  assert.deepEqual([finding.security, finding.accepted_by, merged.passes['agent:ux'].open], [true, 'residual', 1], 'the twin takes the mark on the read, and the finding blocks');
  assert.equal(merged.index['R1-1'].state, 'open', 'its index entry is open');
});

test('a merged read gives a finding a pass lists as fixed no index entry, so the attest after it closes the entry with its range', (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-absorb-range-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, '.aidrian'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: 'state' } }));
  const project = projectAt(dir);
  const [base, head] = ['a'.repeat(40), 'c'.repeat(40)];
  const ux = { head, reviewer: 'codex-local', itemized: true, findings: 0, open: 0, list: [] };
  const planNote = { head, base, current: ['agent:ux', 'agent:fix'], passes: {} };
  writeLocalState(project, { ...emptyState(7, 'o/r'), idCounter: 2, rounds: [{ head, at: ISO }], planNote, passes: { 'agent:ux': ux } }, { repo: 'o/r' });
  const own = readLocalState(project, 7, 'o/r');
  // A newer record under the old name, which a session on an older plugin wrote, with a pass that lists a finding as
  // fixed and no index entry for it.
  const fixed = { id: 'R1-2', mint: '00000002', title: 'Refund total unchecked', file: 'src/app.js', severity: 'high', disposition: 'fix_now', state: 'fixed' };
  const old = { ...own, revision: own.revision + 4, passes: { ...own.passes, 'agent:fix': { head, reviewer: 'codex-local', itemized: true, findings: 1, open: 0, list: [fixed] } } };
  writeFileSync(recordFile(project, 7, null), `${JSON.stringify(old, null, 2)}\n`);
  const merged = readLocalState(project, 7, 'o/r');
  assert.ok(merged.passes['agent:fix'], 'the reader merged the old-name record');
  assert.equal(merged.index['R1-2'], undefined, 'the read writes no index entry, which would have no range');
  recordPass(project, { pr: 7, repo: 'o/r', pass: 'agent:ux', head, reviewer: 'codex-local', findings: 0, fixed: 0 });
  const entry = readLocalState(project, 7, 'o/r').index['R1-2'];
  assert.deepEqual([entry?.state, entry?.closed_in], ['fixed', { from: base, to: head }], 'the attest closes it with the range from the plan note\'s base');
});

test('the record with 200 itemized findings in one pass, each with an id and a full body, fits the comment or is held, on a private repository', () => {
  const next = rng(200);
  const head = 'c'.repeat(40);
  const list = Array.from({ length: 200 }, (_, i) => ({ id: `R1-${i + 1}`, mint: (i + 1).toString(16).padStart(8, '0'), file: `src/f${i % 7}.js`, line: 10 + i, title: prose(next, 8), body: prose(next, 300), severity: ['high', 'medium', 'low'][i % 3], state: 'open', disposition: 'fix_now' }));
  const state = { ...emptyState(7, 'o/r'), revision: 3, idCounter: 200, passes: { 'engine:codex-local': { head, reviewer: 'codex-local', findings: 200, open: 200, list } } };
  const body = summaryBody(state, null, 'fix_required', OPEN);
  assert.ok(body.length <= BODY_LIMIT + 5_000, `${body.length} characters`);
  const record = stateFromComment(body, 7);
  if (record) assert.equal(record.passes['engine:codex-local'].list.length, 200);
  else assert.equal(heldRevision(body), 3, 'or held exactly as before');
});

test('a waiver above low on a pass from an earlier plan survives adoption of a public copy, and still holds auto-merge', (t) => {
  const { root, head } = checkout(t);
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-hold-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, '.aidrian'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: 'state' } }));
  const project = projectAt(dir);
  const old = 'slice:codex-local:0123456789';
  const state = {
    ...emptyState(7, 'o/r'), revision: 4, outcome: { status: 'received', head, at: ISO },
    // The step's note keeps the slice of an earlier packing that this head's plan no longer names.
    planNote: { head, passes: { 'engine:codex-local': { stage: 'independent', reviewer: 'codex-local', security: false }, [old]: { stage: 'independent', reviewer: 'codex-local', security: false } }, pairs: [] },
    passes: {
      'engine:codex-local': { head, reviewer: 'codex-local', findings: 0, open: 0, list: [] },
      [old]: { head, reviewer: 'codex-local', findings: 1, open: 0, list: [], carried: [{ id: 'R1-2', mint: '00000002', ruled_id: 'R1-1', title: 'Retry loop', already_ruled: 'Retry loop', file: 'src/a.js', severity: 'medium', settled_severity: 'medium', residual: 'Retry loop: callers time out first', from: 'residual', ended: true }] },
    },
  };
  const body = summaryBody(state, null, 'received', { reading: { visibility: 'PUBLIC', inside: true }, checker: checker(), root, names: [] });
  const adopted = readRecord(project, 7, [{ id: 1, body, author_association: 'MEMBER' }], 'o/r').state;
  assert.ok(adopted.passes[old], 'the pass of the earlier plan is on the copy');
  assert.match(reviewProblem(adopted, head) ?? '', /waived finding R1-1, above low severity and no listing holds it fixed/u);
});

test('the review step stops only on a finding with no text that is not this machine`s own', () => {
  const own = { ...emptyState(7, 'o/r'), passes: { p: { head: 'h', list: [{ id: 'R1-1', mint: '0000000a', title: ' ', severity: 'high', state: 'open', disposition: 'fix_now' }] } } };
  assert.equal(untextedBlocking(own, own), null, 'its own finding, held by id and mint mark');
  assert.equal(untextedBlocking(own, null), 'R1-1');
  const adopted = structuredClone(own);
  adopted.passes.p.list[0].adopted = true;
  assert.equal(untextedBlocking(adopted, adopted), 'R1-1', 'one adopted from another machine`s copy, even once written locally');
});

test('an edit keeps only the plan block`s own lines: with no reasons and no engine line, a quota line is not kept, and a stage no copy names reads as a stage', (t) => {
  const { root, head } = checkout(t);
  const state = { ...emptyState(7, 'o/r'), revision: 3, quotaStops: [{ head, stage: 'independent', reviewer: 'codex-local', passes: [], at: ISO, chosen_at: ISO, choice: 'human', signoff: { at: ISO, by: 'Jane Private Person' } }] };
  const plan = { head, depth: 'none', reasons: [], flows: [], stages: [], engine: null };
  const earlier = summaryBody(state, plan, 'received', { reading: PRIVATE_READING, checker: checker(), root });
  assert.match(earlier, /Jane Private Person/u);
  const later = refreshSummary(earlier, { ...state, revision: 4 }, { reading: { visibility: 'PUBLIC', inside: true }, checker: checker(), root, names: [] });
  assert.doesNotMatch(later, /Jane Private Person|undefined/u);
  assert.match(later, /so the Human reviewed a stage instead, signed off \(an audit entry, not proof\)/u);
});

test('a machine fills its own override lines only into a copy of its own review', (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-lineage-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, '.aidrian'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: 'state' } }));
  const project = projectAt(dir);
  const head = 'd'.repeat(40);
  writeLocalState(project, { ...emptyState(7, 'o/r'), rounds: [{ head, at: ISO }], overrides: ['Tester overruled the violated verdict on f/i at ddddddd: it holds'] });
  const copy = (rounds) => summaryBody({ ...emptyState(7, 'o/r'), revision: 9, rounds, overrides: ['round 2 ran the independent stage first'] }, null, 'x', OPEN);
  const same = readRecord(project, 7, [{ id: 1, body: copy([{ head, at: ISO }]), author_association: 'MEMBER' }], 'o/r').state;
  assert.equal(same.overrides.length, 2, 'the same first round: this machine`s line is filled');
  const other = readRecord(project, 7, [{ id: 1, body: copy([{ head: 'e'.repeat(40), at: ISO }]), author_association: 'MEMBER' }], 'o/r').state;
  assert.deepEqual(other.overrides, ['round 2 ran the independent stage first'], 'a restarted review gets none');
});


// ---- The finding index in the posted copy (S1b) ----

test('the posted copy with the finding index: no title in the index or in a refused id`s dropped note on any reading but PRIVATE, and no title of a closed entry on any', (t) => {
  const { root, head } = checkout(t);
  const state = sentinelRecord(head);
  recordFindings(state, 'agent:code-reviewer', { head, reviewer: 'code-reviewer', findings: 1, open: 1, verdicts: [], list: [{ title: `${S} refused`, body: `${S} body`, file: 'src/b.js', line: 5, severity: 'medium', state: 'open', disposition: 'fix_now', returned_id: `R9-9 ${S}` }] }, { mint: true, paths: gitPaths(root).at(head), listed: [] });
  const [refused] = state.passes['agent:code-reviewer'].list;
  assert.deepEqual(state.passes['agent:code-reviewer'].dropped, [`${refused.id}: its returned id is not an open finding its input listed, so it was read as no id`]);
  assert.deepEqual(Object.keys(state.index).sort(), ['R1-1', refused.id].sort(), 'every finding has its entry; the rulings that name R1-1 take none of their own');
  Object.assign(state.index['R1-1'], { state: 'not_reported', closed_in: { from: head, to: head } });
  assert.equal(state.index['R1-1'].title, `${S} title`, 'this machine keeps it');
  for (const [label, reading] of NOT_PRIVATE) {
    const post = reading === undefined ? {} : { reading, checker: checker(), root, names: [] };
    for (const [how, body] of writes(state, head, post)) {
      const record = stateFromComment(body, 7);
      assert.ok(!JSON.stringify(record).includes(S), `${label}, ${how}: S in the decoded record`);
      assert.ok(!JSON.stringify(record).includes(T), `${label}, ${how}: T in the decoded record`);
      assert.ok(record.index[refused.id], `${label}, ${how}: the entry is posted by its id`);
      assert.ok(!('reviewer' in record.index[refused.id]), `${label}, ${how}: the recording reviewer stays local`);
    }
  }
  const { copy } = postedCopy(state, { reading: PRIVATE_READING, checker: { allows: () => true }, root, names: [] });
  assert.equal(copy.index['R1-1'].title, undefined, 'a closed entry holds no title on a private repository either');
  assert.equal(copy.index[refused.id].title, `${S} refused`, 'an open one does, there');
  assert.ok(!('reviewer' in copy.index[refused.id]));
  assert.ok(!JSON.stringify(copy.passes['agent:code-reviewer'].dropped).includes(S), 'the refused id`s note names it by its own id alone');
});

test('the twin match reads the index: an agent finding rated medium at an exec high finding`s place, and a medium report after the high id closed as fixed, post no file or line', (t) => {
  const { root, head } = checkout(t);
  const paths = gitPaths(root).at(head);
  const note = { head, passes: { 'engine:codex-local': { stage: 'independent', reviewer: 'codex-local', security: false }, 'agent:code-reviewer': { stage: 'local', reviewer: 'code-reviewer', security: false } }, pairs: [] };
  const state = { ...emptyState(7, 'o/r'), revision: 2, floored: true, rounds: [{ head, at: ISO }], planNote: note, dispatched: { 'agent:code-reviewer': { head, files: null, stage: 'local', security: false } } };
  const [high] = recordFindings(state, 'engine:codex-local', { head, reviewer: 'codex-local', findings: 1, open: 1, list: [{ title: 'Refund total unchecked', file: 'src/a.js', line: 10, severity: 'high' }] }, { mint: true, paths }).list;
  const agent = (line) => recordFindings(state, 'agent:code-reviewer', { head, reviewer: 'code-reviewer', findings: 1, open: 1, list: [{ title: `Other words ${line}`, file: 'src/a.js', line, severity: 'medium', likelihood: 'plausible', affects: 'users', state: 'open', disposition: 'fix_now' }] }, { mint: true, paths }).list[0];
  const post = { reading: { visibility: 'PUBLIC', inside: true }, checker: checker(), root, names: [] };
  const medium = agent(11);
  let posted = postedCopy(state, post).copy;
  assert.deepEqual([posted.passes['agent:code-reviewer'].list[0].file, posted.passes['agent:code-reviewer'].list[0].line, posted.passes['agent:code-reviewer'].list[0].security], [undefined, undefined, true], 'the itemized twin of the exec high finding');
  assert.deepEqual([posted.index[medium.id].file, posted.index[medium.id].security], [undefined, true]);
  // The high finding's id closes as fixed; nothing but its closed entry holds it.
  recordFindings(state, 'engine:codex-local', { head, reviewer: 'codex-local', findings: 0, open: 0, list: [] }, { mint: true, paths });
  delete state.passes['agent:code-reviewer'];
  Object.assign(state.index[high.id], { state: 'fixed', closed_in: { from: head, to: head } });
  delete state.index[medium.id];
  const after = agent(12);
  assert.notEqual(after.id, high.id);
  posted = postedCopy(state, post).copy;
  assert.deepEqual([posted.passes['agent:code-reviewer'].list[0].file, posted.passes['agent:code-reviewer'].list[0].line, posted.passes['agent:code-reviewer'].list[0].security], [undefined, undefined, true], 'the report after the id closed');
});

test('prunePasses deletes no index entry', () => {
  const slices = [{ key: 'apps/web', files: ['apps/web/a.ts'] }];
  const index = { 'R1-1': { id: 'R1-1', mint: '00000001', title: 't', state: 'open', pass: 'slice:codex-local:0123456789' } };
  const state = { ...emptyState(7, 'o/r'), index: JSON.parse(JSON.stringify(index)), passes: { 'slice:codex-local:0123456789': { head: 'h', files: ['gone.ts'], findings: 1, open: 1, list: [{ id: 'R1-1', mint: '00000001', title: 't' }] } } };
  prunePasses(state, slices);
  assert.deepEqual([Object.keys(state.passes), state.index], [[], index]);
});

test('the record with 200 itemized findings in one pass, each with a full body and an index entry, fits the comment or is held, on a private repository', () => {
  const next = rng(201);
  const head = 'c'.repeat(40);
  const list = Array.from({ length: 200 }, (_, i) => ({ id: `R1-${i + 1}`, mint: (i + 1).toString(16).padStart(8, '0'), file: `src/f${i % 7}.js`, line: 10 + i, title: prose(next, 8), body: prose(next, 300), severity: ['high', 'medium', 'low'][i % 3], likelihood: 'plausible', affects: 'users', state: 'open', disposition: 'fix_now' }));
  const state = { ...emptyState(7, 'o/r'), revision: 3, idCounter: 200, passes: { 'engine:codex-local': { head, reviewer: 'codex-local', findings: 200, open: 200, list } } };
  recordFindings(state, null, null);
  assert.equal(Object.keys(state.index).length, 200);
  const body = summaryBody(state, null, 'fix_required', { ...OPEN, publish: { summary: 'findings' } });
  assert.ok(body.length <= BODY_LIMIT, `${body.length} characters`);
  const record = stateFromComment(body, 7);
  if (record) assert.deepEqual([record.passes['engine:codex-local'].list.length, Object.keys(record.index).length], [200, 200]);
  else assert.equal(heldRevision(body), 3, 'held, as before');
});

// Each call of the review record this test makes, on pull request 7 of o/r at `head`.
function recordCalls(project, head) {
  return {
    'readLocalState of a repository': () => assert.equal(readLocalState(project, 7, 'o/r').pr, 7),
    'readLocalState with no repository': () => assert.equal(readLocalState(project, 7).pr, 7),
    writeLocalState: () => writeLocalState(project, emptyState(7, 'o/r'), { repo: 'o/r' }),
    recordPass: () => recordPass(project, { pr: 7, repo: 'o/r', pass: 'engine:codex-local', head, reviewer: 'codex-local', findings: 0, fixed: 0 }),
  };
}

test('one read or write of the review record asks git once for each fact it reads in its folder', (t) => {
  // No state.dir: the default state folder is keyed by origin's URL and the prefix, and every other remote's folder is
  // read too. With an origin, the roots go unread (project.mjs projectId reads them only without one); with no remote,
  // a config read that exits 1 is kept once the roots read answers, so each call reads all four. Without a scope of its
  // own, each call reads some of them several times.
  const fixtures = {
    'origin and another remote': { remotes: [['origin', 'https://github.com/o/r.git'], ['parent', 'https://github.com/up/r.git']], facts: ['prefix', 'origin', 'remotes'] },
    'no remote': { remotes: [], facts: Object.keys(FACT_READS) },
  };
  for (const [fixture, { remotes, facts }] of Object.entries(fixtures)) {
    const { root, head } = checkout(t, fixture);
    for (const [name, url] of remotes) execFileSync('git', ['-C', root, 'remote', 'add', name, url]);
    const project = projectAt(root);
    writeLocalState(project, emptyState(7, 'o/r'), { repo: 'o/r' });
    const once = Object.fromEntries(facts.map((fact) => [`${root} ${fact}`, 1]));
    for (const [name, act] of Object.entries(recordCalls(project, head))) {
      assert.deepEqual(tally(factReads(t, act)), once, `${fixture}: ${name} reads each of ${facts.join(', ')} once`);
    }
  }
});

test('attest reads the forge outside its git facts, and reads them again for the write after it', (t) => {
  const { root, head } = checkout(t);
  execFileSync('git', ['-C', root, 'remote', 'add', 'origin', 'https://github.com/o/r.git']);
  const project = projectAt(root);
  writeLocalState(project, emptyState(7, 'o/r'), { repo: 'o/r' });
  // A posted copy newer than this machine's record, so readRecord asks for the forge's reading, which says public.
  const posted = summaryBody({ ...emptyState(7, 'o/r'), revision: 9 }, null, 'x', { reading: { visibility: 'PUBLIC', inside: true }, checker: checker(), root, names: [] });
  const remote = [{ id: 1, body: posted, author_association: 'MEMBER' }];
  const reads = factReads(t, (mark) => recordPass(project, {
    pr: 7, repo: 'o/r', pass: 'engine:codex-local', head, reviewer: 'codex-local', findings: 0, fixed: 0, remote,
    reading: () => (mark(), { visibility: 'PUBLIC', inside: true }),
  }));
  const at = reads.indexOf(READING_MARK);
  assert.ok(at > 0, `the reading ran after the record's first reads: ${reads.join(' | ')}`);
  assert.ok(reads.slice(at + 1).includes(`${root} origin`), `the write after the reading reads origin again: ${reads.join(' | ')}`);
  assert.equal(readLocalState(project, 7, 'o/r').passes['engine:codex-local'].head, head, 'the pass is written');
});

// The review settings a finished review was planned under (issue #257): the review step records them on the outcome,
// and `aidrian pr auto-merge` compares them with what the branches hold now.
const planned = (review = {}, branch = 'main') => ({ branch, ...reviewSettings(checkReview(review, '.aidrian/config.json', [])) });

test('noteOutcome keeps the review settings on a received or none_needed outcome alone, and only in their shape', () => {
  const settings = planned({ flows: { pay: { files: ['src/pay/**'] } } });
  for (const status of ['received', 'none_needed']) {
    const state = noteOutcome(emptyState(7, 'o/r'), { status, head: 'a'.repeat(40), settings, plan: { depth: 'none', reasons: ['x'] } });
    assert.deepEqual(state.outcome.settings, settings, status);
  }
  for (const status of ['round_limit', 'incomplete', 'fix_required', 'error']) {
    assert.equal(Object.hasOwn(noteOutcome(emptyState(7, 'o/r'), { status, head: 'a'.repeat(40), settings }).outcome, 'settings'), false, status);
  }
  for (const [label, bad] of [['no branch', { ...settings, branch: '' }], ['a short digest', { ...settings, digest: 'abc' }], ['a key that is no digest', { ...settings, keys: { flows: 1 } }], ['none', null]]) {
    assert.equal(Object.hasOwn(noteOutcome(emptyState(7, 'o/r'), { status: 'received', head: 'a'.repeat(40), settings: bad }).outcome, 'settings'), false, label);
  }
});

test('the review step\'s reader and the gate\'s read one review group into one digest, whatever the key order', () => {
  // The step reads a branch's group as in-force.mjs baseReviewAt does, checkReview over the file's `review`, or over {}
  // with none; the gate through configFromText. The step test below holds baseReviewAt itself to it at a real commit.
  const texts = [
    { version: 1 },
    { version: 1, review: {} },
    { version: 1, review: { flows: { pay: { files: ['src/pay/**'], signoff: 'human', invariants: [{ id: 'p1', text: 'never twice' }] } }, rules: [{ when: { anyFiles: ['src/**'] }, depth: 'split' }] } },
    { version: 1, review: { ignore: ['dist/**'], nonBehaviour: ['**/*.md', 're:('], planCommand: 'node plan.mjs', approvals: { allow: true } } },
  ];
  for (const config of texts) {
    const step = reviewSettings(checkReview(config.review ?? {}, '.aidrian/config.json', []));
    assert.deepEqual(step, reviewSettings(configFromText(JSON.stringify(config), '.aidrian/config.json').review), JSON.stringify(config));
  }
  const a = reviewSettings(checkReview({ flows: { pay: { files: ['a'], signoff: 'human' } }, ignore: ['x'] }, 'c', []));
  const b = reviewSettings(checkReview({ ignore: ['x'], flows: { pay: { signoff: 'human', files: ['a'] } } }, 'c', []));
  assert.deepEqual(a, b, 'the order a file writes its keys in is no change');
  const c = reviewSettings(checkReview({ flows: { pay: { files: ['a'], signoff: 'human' } }, ignore: ['y'] }, 'c', []));
  assert.notEqual(a.digest, c.digest);
  assert.deepEqual(Object.keys(a.keys).filter((key) => a.keys[key] !== c.keys[key]), ['ignore'], 'the key that changed, alone');
});

test('a finished review step records the base branch and the digest of its review group, a carried review as its carry was checked', async (t) => {
  const baseConfig = { version: 1, review: { flows: { booking: { files: ['src/booking/**'] } }, rules: [{ when: { anyFiles: ['src/**'] }, depth: 'single' }], ignore: ['dist/**'] } };
  // What the gate reads from the same file: the step's reader must give the same digest (in-force.mjs baseReviewAt).
  const expected = { branch: 'main', ...reviewSettings(configFromText(JSON.stringify(baseConfig), '.aidrian/config.json').review) };
  // process-proof: the review step reads the base branch's committed config.json at its tip through git, which an in-process fake cannot stand in for.
  const docs = runRepo(t, { baseConfig, change: (write) => write('docs/guide.md', 'hello\n') });
  assert.equal((await docs.step({ exec: runClean })).status, 'none_needed');
  assert.deepEqual(readLocalState(docs.project, 7).outcome.settings, expected, 'none_needed');
  assert.equal(plannedSettings(docs.project, 'f'.repeat(40), 'main'), null, 'a base commit with no config there gives none');
  assert.equal(plannedSettings(docs.project, readLocalState(docs.project, 7).outcome.head, ''), null, 'no branch name gives none');
  // process-proof: a received review needs a real reviewed head, and the carry below a real merge commit from main onto it.
  const code = runRepo(t, { baseConfig, change: (write) => write('src/app.js', 'export const app = 2;\n') });
  assert.equal((await code.step({ exec: runClean })).status, 'received');
  assert.deepEqual(readLocalState(code.project, 7).outcome.settings, expected, 'received');
  // A clean merge from main carries the review: the settings are main's at the tip the carry was checked against.
  // process-proof: main moves past the reviewed head's base with a real commit, which the clean merge then brings in.
  code.git('switch', '-q', 'main');
  code.write('src/lib.js', 'export const lib = 1;\n');
  // process-proof: the commit on main, then the merge of main onto the reviewed branch, as the review step reads them from git.
  for (const args of [['add', '-A'], ['commit', '-q', '-m', 'lib'], ['switch', '-q', 'feat'], ['merge', '-q', '--no-edit', 'main']]) code.git(...args);
  const carried = await code.step({ exec: runClean });
  assert.deepEqual([carried.status, typeof carried.carried_from], ['received', 'string']);
  assert.deepEqual(readLocalState(code.project, 7).outcome.settings, expected, 'carried');
  // An outcome that is no finished review keeps none.
  noteLocalOutcome(code.project, 7, 'o/r', { status: 'incomplete', head: carried.head, reason: 'stopped' });
  assert.equal(Object.hasOwn(readLocalState(code.project, 7).outcome, 'settings'), false);
});

test('the posted copy leaves out the review settings a finished review was planned under, private or not (#257)', () => {
  const state = noteOutcome(emptyState(7, 'o/r'), { status: 'received', head: 'a'.repeat(40), settings: planned() });
  assert.ok(state.outcome.settings, 'this machine keeps them');
  for (const [label, post] of [['private, from inside the team', OPEN], ['public', { reading: { visibility: 'PUBLIC', inside: true }, checker: { allows: () => true } }]]) {
    const { copy } = postedCopy(state, post);
    assert.equal(copy.outcome.status, 'received', label);
    assert.equal(Object.hasOwn(copy.outcome, 'settings'), false, label);
  }
  assert.ok(state.outcome.settings, 'the record itself is unchanged');
});

// The review settings a step plans under, as a commit of main holding `review` gives them to the gate.
const onMain = (review) => ({ branch: 'main', ...reviewSettings(configFromText(JSON.stringify({ version: 1, review }), '.aidrian/config.json').review) });
const seenOf = (record) => ({ branch: record.settingsSeen?.branch, digest: record.settingsSeen?.digest });

test('a step after the base changed its review settings restarts the review, and the next reviews the whole change again (#257)', async (t) => {
  const inputs = [];
  const counting = async (reviewer, input) => (inputs.push(input), runClean());
  // process-proof: the step reads the base tip's committed config.json through git, and the reuse it judges is of a real reviewed head.
  const r = runRepo(t, { baseConfig: { version: 1, review: { ignore: ['dist/**'] } }, change: (write) => write('src/app.js', 'export const app = 2;\n') });
  assert.equal((await r.step({ exec: counting })).status, 'received');
  const first = inputs.length;
  assert.ok(first > 0, 'the reviewer ran');
  assert.deepEqual(seenOf(readLocalState(r.project, 7)), { branch: 'main', digest: onMain({ ignore: ['dist/**'] }).digest }, 'the record keeps the settings it planned under');
  assert.equal((await r.step({ exec: counting })).status, 'received');
  assert.equal(inputs.length, first, 'a second step under the same settings reuses the result');
  // main changes one review setting, and the pull request pushes another commit as well, which leaves its merge base.
  // process-proof: the settings change is written on a real main branch, checked out for it.
  r.git('switch', '-q', 'main');
  r.write('.aidrian/config.json', JSON.stringify({ version: 1, review: { ignore: ['dist/**', 'build/**'] } }));
  // process-proof: the settings change is a real commit on main, which the step reads as the base tip.
  for (const args of [['add', '-A'], ['commit', '-q', '-m', 'ignore build'], ['switch', '-q', 'feat']]) r.git(...args);
  r.write('src/more.js', 'export const more = 1;\n');
  // process-proof: the push is a real commit on the head, whose delta from the stale result the rerun must not take.
  r.commit('more');
  const restarted = await r.step({ exec: counting });
  assert.deepEqual([restarted.status, restarted.retry_recommended], ['incomplete', true]);
  assert.match(restarted.reason, /other review settings than the ones this review was planned under/u);
  assert.equal(inputs.length, first, 'the step that restarts launches no reviewer');
  const record = readLocalState(r.project, 7);
  assert.deepEqual([record.passes, record.outcome.status, Object.hasOwn(record.outcome, 'settings')], [{}, 'incomplete', false], 'no result judged under the old settings is left to reuse, anchor a delta, or carry');
  const now = onMain({ ignore: ['dist/**', 'build/**'] });
  assert.deepEqual(seenOf(record), { branch: 'main', digest: now.digest });
  assert.equal((await r.step({ exec: counting })).status, 'received');
  assert.ok(inputs.length > first, 'the passes run again');
  assert.equal(inputs.at(-1).context, 'full', 'over the whole change, never the delta since a result judged under the old settings');
  assert.deepEqual(readLocalState(r.project, 7).outcome.settings, now);
  const again = inputs.length;
  assert.equal((await r.step({ exec: counting })).status, 'received');
  assert.equal(inputs.length, again, 'and once run under the new settings, it is reused again');
  // A record that keeps no settings it planned under, as one written before it kept them, restarts too.
  const older = readLocalState(r.project, 7);
  delete older.settingsSeen;
  writeLocalState(r.project, older);
  assert.equal((await r.step({ exec: counting })).status, 'incomplete');
  assert.equal(inputs.length, again, 'with no reviewer');
});

test('a clean merge onto a head a step reviewed before the record kept its settings carries nothing on its first step (#257)', async (t) => {
  let runs = 0;
  const counting = async () => (runs += 1, runClean());
  // process-proof: the carry reads a real clean merge commit from main onto the reviewed head through git.
  const r = runRepo(t, { change: (write) => write('src/app.js', 'export const app = 2;\n') });
  assert.equal((await r.step({ exec: counting })).status, 'received');
  const first = runs;
  // A record a step wrote before it kept the settings it planned under, with a round and a finished outcome.
  const older = readLocalState(r.project, 7);
  delete older.settingsSeen;
  delete older.outcome.settings;
  writeLocalState(r.project, older);
  // process-proof: main moves with a file outside the change, then merges onto the reviewed head cleanly, as the carry needs.
  r.git('switch', '-q', 'main');
  r.write('src/lib.js', 'export const lib = 1;\n');
  // process-proof: the commit on main and the clean merge onto the reviewed branch, which the step reads from git.
  for (const args of [['add', '-A'], ['commit', '-q', '-m', 'lib'], ['switch', '-q', 'feat'], ['merge', '-q', '--no-edit', 'main']]) r.git(...args);
  const restarted = await r.step({ exec: counting });
  assert.deepEqual([restarted.status, typeof restarted.carried_from, runs], ['incomplete', 'undefined', first], 'the carry the step reached is saved as the restart');
  assert.equal(Object.hasOwn(readLocalState(r.project, 7).outcome, 'settings'), false, 'with no settings for the gate');
  const next = await r.step({ exec: counting });
  assert.deepEqual([next.status, typeof next.carried_from], ['received', 'undefined'], 'reviewed, not carried');
  assert.ok(runs > first);
});

test('a record an attest wrote before any step restarts nothing: the first step judges what it holds (#257)', async (t) => {
  // process-proof: the step reads the base tip's committed config.json through git, over a real reviewed head.
  const r = runRepo(t, { change: (write) => write('src/app.js', 'export const app = 2;\n') });
  // process-proof: the attest names the real head commit, whose result the first step must reuse rather than drop.
  recordPass(r.project, { pr: 7, repo: 'o/r', pass: 'engine:codex-local', head: r.git('rev-parse', 'HEAD'), reviewer: 'codex-local', findings: 0, fixed: 0 });
  let runs = 0;
  const result = await r.step({ exec: async () => (runs += 1, runClean()) });
  assert.deepEqual([result.status, runs], ['received', 0], 'the attested result stands, and no reviewer runs again');
  assert.equal(readLocalState(r.project, 7).settingsSeen.branch, 'main', 'and the record keeps the settings from here');
});

test('a step retargeted to a base with the same review settings restarts too, since the settings are the base branch`s (#257)', async (t) => {
  // process-proof: the step reads the base tip's committed config.json through git, and the retarget names a real branch at it.
  const r = runRepo(t, { change: (write) => write('src/app.js', 'export const app = 2;\n') });
  assert.equal((await r.step({ exec: runClean })).status, 'received');
  // process-proof: the new base is a real branch at main's tip, which the step reads the settings from.
  r.git('branch', 'release', 'main');
  const change = r.forge.change;
  r.forge.change = (...args) => ({ ...change(...args), baseRefName: 'release' });
  assert.equal((await r.step({ exec: runClean })).status, 'incomplete');
  assert.equal(readLocalState(r.project, 7).settingsSeen.branch, 'release');
  assert.equal((await r.step({ exec: runClean })).status, 'received');
  assert.equal(readLocalState(r.project, 7).outcome.settings.branch, 'release');
});

test('a clean merge from a base that changed its review settings carries nothing: the step restarts, and the next reviews afresh (#257)', async (t) => {
  let runs = 0;
  const counting = async () => (runs += 1, runClean());
  // process-proof: the carry reads a real clean merge commit from main onto the reviewed head through git.
  const r = runRepo(t, { baseConfig: { version: 1, review: { ignore: ['dist/**'] } }, change: (write) => write('src/app.js', 'export const app = 2;\n') });
  assert.equal((await r.step({ exec: counting })).status, 'received');
  const first = runs;
  // main changes a review setting and another file, and merges onto the reviewed head cleanly.
  // process-proof: main's next commit is written on a real main branch, checked out for it, before the merge.
  r.git('switch', '-q', 'main');
  r.write('.aidrian/config.json', JSON.stringify({ version: 1, review: { ignore: ['other/**'] } }));
  r.write('src/lib.js', 'export const lib = 1;\n');
  // process-proof: main moves past the reviewed head's base, then merges onto it cleanly, as the carry needs.
  for (const args of [['add', '-A'], ['commit', '-q', '-m', 'lib'], ['switch', '-q', 'feat'], ['merge', '-q', '--no-edit', 'main']]) r.git(...args);
  const restarted = await r.step({ exec: counting });
  assert.deepEqual([restarted.status, typeof restarted.carried_from, runs], ['incomplete', 'undefined', first], 'no carry, and no reviewer');
  const next = await r.step({ exec: counting });
  assert.deepEqual([next.status, typeof next.carried_from], ['received', 'undefined'], 'reviewed, not carried');
  assert.ok(runs > first, 'the reviewer ran');
  assert.deepEqual(readLocalState(r.project, 7).outcome.settings, onMain({ ignore: ['other/**'] }));
});

// main changes its review settings to `review`, in a real commit the step reads as the base tip, and feat stays.
const changeMainReview = (r, review) => {
  // process-proof: the settings change is a real commit on main, checked out for it, which the step reads through git.
  r.git('switch', '-q', 'main');
  r.write('.aidrian/config.json', JSON.stringify({ version: 1, review }));
  // process-proof: the commit on main, then back to the reviewed branch, as the step reads them from git.
  for (const args of [['add', '-A'], ['commit', '-q', '-m', 'review settings'], ['switch', '-q', 'feat']]) r.git(...args);
};

// An ended waiver above low: an accepted residual waived finding `ruled`, raised by `pass`, which no pass offers now.
const endedWaiver = (ruled, title) => ({ id: 'R1-9', mint: '00000009', ruled_id: ruled, title, already_ruled: title, file: 'src/app.js', severity: 'medium', settled_severity: 'medium', residual: `${title}: callers time out first`, from: 'residual', ended: true });
// A fix_now above low that a residual line of the body accepted (settled.mjs acceptByBody).
const bodyAcceptedFinding = (id, title) => ({ id, mint: '0000000b', title, file: 'src/app.js', line: 1, body: 'x', severity: 'medium', likelihood: 'plausible', affects: 'operators', state: 'accepted', disposition: 'fix_now', accepted_by: 'residual' });

test('a restart keeps an ended waiver above low: the fresh review weighs it again, and the gate still refuses while the pass that raised it did not (#257)', async (t) => {
  const inputs = [];
  const counting = async (reviewer, input) => (inputs.push(input), runClean());
  // process-proof: the step reads the base tip's committed config.json through git, over a real reviewed head.
  const r = runRepo(t, { baseConfig: { version: 1, review: { ignore: ['dist/**'] } }, change: (write) => write('src/app.js', 'export const app = 2;\n') });
  assert.equal((await r.step({ exec: counting })).status, 'received');
  const seeded = readLocalState(r.project, 7);
  const head = seeded.outcome.head;
  const [live] = Object.keys(seeded.passes);
  // Two waivers the record holds, ended: one raised by the pass the plan still runs, one by a pass the settings in
  // force no longer plan, as a reviewer a settings change removed.
  seeded.passes[live].carried = [endedWaiver('R1-1', 'Retry loop')];
  seeded.passes['agent:old'] = { head, reviewer: 'code-reviewer', findings: 1, open: 0, list: [], carried: [{ ...endedWaiver('R1-2', 'Lost update'), id: 'R1-8', mint: '00000008' }] };
  seeded.index = { ...seeded.index, 'R1-1': { id: 'R1-1', pass: live, title: 'Retry loop', file: 'src/app.js', severity: 'medium', state: 'accepted' }, 'R1-2': { id: 'R1-2', pass: 'agent:old', title: 'Lost update', file: 'src/app.js', severity: 'medium', state: 'accepted' } };
  writeLocalState(r.project, seeded);
  changeMainReview(r, { ignore: ['dist/**', 'build/**'] });
  assert.equal((await r.step({ exec: counting })).status, 'incomplete', 'the restart');
  const restarted = readLocalState(r.project, 7);
  assert.equal(restarted.passes[live]?.head, undefined, 'no result is left to reuse');
  assert.match(acceptanceProblem(restarted, head, null) ?? '', /waived a finding above low severity/u, 'the restart drops no hold');
  const before = inputs.length;
  assert.equal((await r.step({ exec: counting })).status, 'received', 'a full review under the new settings');
  assert.ok(inputs.length > before, 'the pass ran again');
  const context = inputs.at(-1).priorFindings.map((each) => each.title);
  assert.ok(context.includes('Retry loop') && context.includes('Lost update'), `the fresh review weighs both again: ${JSON.stringify(context)}`);
  const record = readLocalState(r.project, 7);
  assert.equal(record.outcome.head, head);
  // The body no longer lists either. The waiver the live pass weighed again on this head ends, as on any head; the one
  // whose pass did not run again still waits for the Human.
  const accepts = bodyAccepts('## Summary\n\nNothing accepted.\n');
  const problem = reviewProblem(record, head, {}, { accepts }) ?? '';
  assert.match(problem, /Lost update/u, 'the gate still refuses on the waiver no pass weighed again');
  assert.doesNotMatch(problem, /Retry loop/u);
  assert.match(reviewProblem(record, head) ?? '', /waived a finding above low severity and no listing holds it fixed/u, 'and a judge reading the record at the cap still waits');
});

test('a restart keeps a fix_now above low that a residual line accepted, for the Human (#257)', async (t) => {
  // process-proof: the step reads the base tip's committed config.json through git, over a real reviewed head.
  const r = runRepo(t, { baseConfig: { version: 1, review: { ignore: ['dist/**'] } }, change: (write) => write('src/app.js', 'export const app = 2;\n') });
  // The body accepts the finding by a residual line, before and after the settings change.
  const body = '## Summary\n\nWhy.\n\n## Accepted residuals\n\n- Unbounded retry: the caller times out first\n';
  const change = r.forge.change;
  r.forge.change = (...args) => ({ ...change(...args), body });
  assert.equal((await r.step({ exec: runClean })).status, 'received');
  const seeded = readLocalState(r.project, 7);
  const head = seeded.outcome.head;
  // A pass the settings in force no longer plan holds a fix_now the body accepted.
  seeded.passes['agent:old'] = { head, reviewer: 'code-reviewer', itemized: true, findings: 1, open: 0, list: [bodyAcceptedFinding('R1-3', 'Unbounded retry')] };
  writeLocalState(r.project, seeded);
  assert.match(reviewProblem(readLocalState(r.project, 7), head) ?? '', /R1-3|residual line/u, 'the hold before the settings change');
  changeMainReview(r, { ignore: ['dist/**', 'build/**'] });
  assert.equal((await r.step({ exec: runClean })).status, 'incomplete', 'the restart');
  assert.match(acceptanceProblem(readLocalState(r.project, 7), head, null) ?? '', /R1-3|residual line/u, 'the restart drops no hold');
  assert.equal((await r.step({ exec: runClean })).status, 'received', 'a full review under the new settings');
  const record = readLocalState(r.project, 7);
  assert.equal(record.outcome.head, head);
  const problem = reviewProblem(record, head, {}, { accepts: bodyAccepts(body) }) ?? '';
  assert.match(problem, /R1-3|residual line/u, `the gate still refuses: ${problem}`);
});

test('an attest answers only the restart generation it was dispatched in: one from before a restart, a retarget to a base with the same settings, or with none is refused (#257)', async (t) => {
  const flows = { booking: { files: ['src/booking/**'], invariants: 'docs/flows/booking.md', require: ['agent:product-manager'] } };
  // process-proof: the step reads the base tip's committed config.json through git and dispatches the flow's agent pass.
  const r = runRepo(t, { baseConfig: { version: 1, review: { flows } }, change: (write) => write('src/booking/book.js', 'export function book() {\n  return lock();\n}\n') });
  const first = await r.step({ exec: runClean });
  assert.equal(first.status, 'dispatch');
  const [pass] = first.dispatch;
  assert.ok(pass.record.includes(' --generation 0'), `the record command carries the generation it was dispatched in: ${pass.record}`);
  const verdicts = JSON.stringify(pass.flows[0].invariants.map((each) => ({ flow: 'booking', invariant: each.id, verdict: 'not_affected', evidence: 'src/booking/book.js:1' })));
  const attest = (generation) => () => recordPass(r.project, { pr: 7, repo: 'o/r', pass: pass.pass, head: first.head, reviewer: 'product-manager', findings: 0, fixed: 0, verdictsText: verdicts, generation });
  const refused = /dispatched before the review last restarted/u;
  changeMainReview(r, { flows, ignore: ['dist/**'] });
  assert.equal((await r.step({ exec: runClean })).status, 'incomplete', 'the restart');
  assert.deepEqual(readLocalState(r.project, 7).restart?.generation, 1);
  assert.throws(attest(0), refused, 'the late attest of the dispatch from before the restart');
  assert.throws(attest(null), refused, 'an attest with no generation, as one an older release dispatched');
  assert.equal(readLocalState(r.project, 7).passes[pass.pass], undefined, 'nothing was recorded');
  const again = await r.step({ exec: runClean });
  assert.equal(again.status, 'dispatch', 'the pass is dispatched again under the new settings');
  assert.ok(again.dispatch[0].record.includes(' --generation 1'), again.dispatch[0].record);
  assert.throws(attest(0), refused, 'the late attest, after the new dispatch of the same pass');
  // The pull request is retargeted to a branch at the same commit, whose review settings are the same: still a restart.
  // process-proof: the retarget's base is a real branch at main's tip, so its settings digest equals main's and only the branch differs.
  r.git('branch', 'release', 'main');
  const change = r.forge.change;
  r.forge.change = (...args) => ({ ...change(...args), baseRefName: 'release' });
  assert.equal((await r.step({ exec: runClean })).status, 'incomplete', 'the retarget restarts the review');
  assert.throws(attest(1), refused, 'the attest of the dispatch before the retarget');
  assert.equal(readLocalState(r.project, 7).passes[pass.pass], undefined, 'nothing was recorded');
  attest(2)();
  assert.equal(readLocalState(r.project, 7).passes[pass.pass].head, first.head, 'the attest of the current generation is recorded');
});

test('an attest that adopts another machine`s newer private record answers that record`s generation, with this machine`s record unchanged (#257)', (t) => {
  const project = lockingProject(t);
  const head = 'a'.repeat(40);
  const theirs = { ...emptyState(7, 'o/r'), revision: 9, updatedAt: '2026-12-01T00:00:00.000Z', rounds: [{ head }], restart: { generation: 2, at: '2026-12-01T00:00:00.000Z' } };
  const remote = [{ id: 1, body: summaryBody(theirs, null, 'x', OPEN), author_association: 'MEMBER' }];
  const attest = (generation) => recordPass(project, { pr: 7, repo: 'o/r', pass: 'mine', head, reviewer: 'r', findings: 0, fixed: 0, remote, reading: OPEN.reading, generation });
  assert.throws(() => attest(0), /dispatched before the review last restarted/u, 'the generation this machine never had is refused');
  attest(2);
  const record = readLocalState(project, 7, 'o/r');
  assert.deepEqual([record.restart?.generation, record.passes.mine?.head], [2, head], 'recorded on the adopted record, whose generation it answered');
});

test('a base whose review settings cannot be read leaves no evidence a readable base reuses: the step restarts once it reads them again (#257)', async (t) => {
  const inputs = [];
  const counting = async (reviewer, input) => (inputs.push(input), runClean());
  const review = { ignore: ['dist/**'] };
  // process-proof: the step reads the base tip's committed config.json through git, over a real reviewed head.
  const r = runRepo(t, { baseConfig: { version: 1, review }, change: (write) => write('src/app.js', 'export const app = 2;\n') });
  assert.equal((await r.step({ exec: counting })).status, 'received');
  // main's config.json stops parsing.
  // process-proof: the broken config is a real commit on main, which the step reads as the base tip.
  r.git('switch', '-q', 'main');
  r.write('.aidrian/config.json', '{ not json');
  // process-proof: the unparsable config must be main's committed tip, which baseReviewAt reads through git and cannot read.
  for (const args of [['add', '-A'], ['commit', '-q', '-m', 'broken'], ['switch', '-q', 'feat']]) r.git(...args);
  assert.equal((await r.step({ exec: counting })).status, 'incomplete', 'settings nobody can read are other settings: the step restarts');
  assert.equal(readLocalState(r.project, 7).settingsSeen.digest, null, 'and the record names settings of unknown provenance');
  const unknown = await r.step({ exec: counting });
  assert.equal(unknown.status, 'received');
  assert.equal(Object.hasOwn(readLocalState(r.project, 7).outcome, 'settings'), false, 'a review under them records no settings for the gate');
  // main's config.json is restored as it was.
  changeMainReview(r, review);
  const before = inputs.length;
  assert.equal((await r.step({ exec: counting })).status, 'incomplete', 'the readable base restarts the review');
  assert.equal(inputs.length, before, 'reusing nothing judged while its settings could not be read');
  assert.equal((await r.step({ exec: counting })).status, 'received');
  assert.ok(inputs.length > before, 'the passes run again');
  assert.deepEqual(readLocalState(r.project, 7).outcome.settings, onMain(review));
});

// A step that reviewed the change under `review`, then the record seeded by `seed`, then main changing its review
// settings, and the step that restarts: the reviewer's inputs and the runner.
async function restartedWith(t, seed) {
  const inputs = [];
  const counting = async (reviewer, input) => (inputs.push(input), runClean());
  // process-proof: the step reads the base tip's committed config.json through git, over a real reviewed head.
  const r = runRepo(t, { baseConfig: { version: 1, review: { ignore: ['dist/**'] } }, change: (write) => write('src/app.js', 'export const app = 2;\n') });
  assert.equal((await r.step({ exec: counting })).status, 'received');
  const seeded = readLocalState(r.project, 7);
  seed(seeded, r);
  writeLocalState(r.project, seeded);
  changeMainReview(r, { ignore: ['dist/**', 'build/**'] });
  assert.equal((await r.step({ exec: counting })).status, 'incomplete', 'the restart');
  return { r, inputs, counting, head: seeded.outcome.head };
}

test('a restart voids the visual captures and their manifest, so the fresh review captures its own matrix (#257)', async (t) => {
  const { r, head } = await restartedWith(t, (state, r) => {
    const head = state.outcome.head;
    Object.assign(state, { captured: { [head]: ['home@desktop'] }, captures: {}, visual: { head, status: 'captured', mode: 'none', captured: 1, of: 1, passes: [] } });
    mkdirSync(captureDir(r.project, 7, head), { recursive: true });
    writeFileSync(path.join(captureDir(r.project, 7, head), 'manifest.json'), JSON.stringify({ head, status: 'captured', entries: [] }));
    assert.ok(readManifest(r.project, 7, head), 'the old matrix`s manifest');
  });
  const record = readLocalState(r.project, 7);
  assert.deepEqual(['captured', 'captures', 'visual'].filter((key) => Object.hasOwn(record, key)), [], 'no capture the old settings asked for is left on the record');
  assert.equal(readManifest(r.project, 7, head), null, 'nor its manifest, which a capture would reuse');
});

test('a restart voids the quota stops, with their choices and stage sign-offs, so a reviewer the new settings define runs (#257)', async (t) => {
  let stop = null;
  const { inputs, counting, r } = await restartedWith(t, (state) => {
    const [pass] = Object.keys(state.passes);
    const stage = state.planNote?.passes?.[pass]?.stage;
    stop = { head: state.outcome.head, stage, reviewer: state.passes[pass].reviewer, passes: [pass], reason: 'usage limit', at: ISO, choice: 'human', signoff: { by: 'Tester', at: ISO } };
    state.quotaStops = [stop];
  });
  assert.ok(stop.stage, 'the seeded stop names the pass`s stage');
  assert.equal(readLocalState(r.project, 7).quotaStops, undefined, 'no stop, choice, or sign-off from before the restart');
  const before = inputs.length;
  assert.equal((await r.step({ exec: counting })).status, 'received');
  assert.ok(inputs.length > before, 'the reviewer ran, rather than the old choice standing in for it');
});

test('a restart keeps no waiver a listing as fixed already discharged (#257)', () => {
  const live = { ...endedWaiver('R1-1', 'Retry loop') };
  const standing = { ...endedWaiver('R1-2', 'Lost update'), id: 'R1-8', mint: '00000008', ended: false };
  const state = { ...emptyState(7, 'o/r'), passes: {
    a: { head: 'a'.repeat(40), reviewer: 'r', findings: 1, open: 0, list: [], carried: [live, standing] },
    b: { head: 'a'.repeat(40), reviewer: 'r', findings: 1, open: 0, list: [{ id: 'R1-1', title: 'Retry loop', file: 'src/app.js', state: 'fixed' }] },
  } };
  assert.deepEqual(restartHolds(state).map((each) => [each.ruled_id, each.ended]), [['R1-2', true]], 'the discharged waiver stays discharged; the standing one is kept, ended');
});
