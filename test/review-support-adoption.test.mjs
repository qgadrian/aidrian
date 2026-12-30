import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import test from 'node:test';

import { fillWithheld } from '../plugins/aidrian/lib/review/publish.mjs';
import { recordOverrule, recordPass } from '../plugins/aidrian/lib/review/record.mjs';
import { readLocalState, readRecord, recordFile, summaryBody } from '../plugins/aidrian/lib/review/state.mjs';
import { clean, OPEN, repo } from './review-run-fixture.mjs';

const head = 'a'.repeat(40);
const pair = { flow: 'booking', invariant: 'unspecified' };
const answer = (evidence) => ({ ...pair, verdict: 'holds', evidence, reason: 'checked' });
const record = (verdicts) => ({ passes: { backer: { head, verdicts } } });

test('withheld verdict restoration requires one identity occurrence on both sides', () => {
  const cases = [
    { name: 'two withheld', local: ['one', 'two'], remote: [undefined, undefined], expected: [undefined, undefined] },
    { name: 'reordered local', local: ['two', 'one'], remote: [undefined, undefined], expected: [undefined, undefined] },
    { name: 'surviving remote first', local: ['one', 'two'], remote: ['remote', undefined], expected: ['remote', undefined] },
    { name: 'surviving remote last', local: ['one', 'two'], remote: [undefined, 'remote'], expected: [undefined, 'remote'] },
    { name: 'local duplicate only', local: ['one', 'two'], remote: [undefined], expected: [undefined] },
    { name: 'remote duplicate only', local: ['one'], remote: [undefined, undefined], expected: [undefined, undefined] },
    { name: 'three local occurrences', local: ['one', 'two', 'three'], remote: [undefined], expected: [undefined] },
    { name: 'three remote occurrences', local: ['one'], remote: [undefined, undefined, undefined], expected: [undefined, undefined, undefined] },
    { name: 'identical local duplicates', local: ['one', 'one'], remote: [undefined], expected: [undefined] },
    { name: 'unique restoration', local: ['one'], remote: [undefined], expected: ['one'] },
    { name: 'fully available duplicates', local: ['one', 'two'], remote: ['remote-two', 'remote-one'], expected: ['remote-two', 'remote-one'] },
  ];
  for (const { name, local, remote, expected } of cases) {
    const theirs = remote.map((evidence) => {
      const verdict = answer(evidence);
      if (evidence === undefined) delete verdict.evidence;
      return verdict;
    });
    const filled = fillWithheld(record(theirs), record(local.map(answer))).passes.backer;
    assert.deepEqual(filled.verdicts.map((v) => v.evidence), expected, name);
    assert.equal(filled.evidenceWithheld === true, expected.includes(undefined), name);
  }
  const remote = record([{ ...answer(undefined), evidence: 'survives' }, { ...answer(undefined), invariant: 'other' }]);
  delete remote.passes.backer.verdicts[1].evidence;
  const local = record([answer('local'), { ...answer('other-citation'), invariant: 'other' }]);
  assert.deepEqual(fillWithheld(remote, local).passes.backer.verdicts.map((v) => v.evidence), ['survives', 'other-citation'], 'different invariant identities remain independently restorable');
  for (const verdict of ['holds', 'not_affected']) {
    const remote = record([{ ...answer(undefined), verdict }]);
    delete remote.passes.backer.verdicts[0].evidence;
    const local = record([{ ...answer('one'), verdict }, { ...answer('two'), verdict }]);
    assert.equal(fillWithheld(remote, local).passes.backer.evidenceWithheld, true, `${verdict}: ambiguity stays unavailable`);
  }
});

test('genuine two-citation completion cannot collapse backing through private adoption', async (t) => {
  const flows = { booking: { files: ['src/booking/**'], require: ['agent:code-reviewer', 'agent:security-engineer'] } };
  // process-proof: genuine completion and citation validation must precede posted-copy adoption and withdrawal.
  const r = repo(t, { baseConfig: { version: 1, github: { maxReviewRounds: 5 }, review: { flows } },
    change: (write) => write('src/booking/a.js', 'one\ntwo\n') });
  const first = await r.step({ exec: clean });
  const citations = ['src/booking/a.js:1', 'src/booking/a.js:2'];
  const backer = first.dispatch.find((p) => p.agent === 'code-reviewer');
  for (const pass of first.dispatch) {
    const verdicts = pass === backer ? citations.map(answer) : [{ ...answer(citations[0]), verdict: 'violated' }];
    recordPass(r.project, { pr: 7, repo: 'o/r', head: first.head, pass: pass.pass, reviewer: pass.agent, findings: 0, fixed: 0, verdictsText: JSON.stringify(verdicts) });
  }
  assert.equal((await r.step({ exec: clean })).status, 'fix_required');
  recordOverrule(r.project, { pr: 7, repo: 'o/r', ...pair, head: first.head, by: 'Tester', reason: 'caller checks' });
  assert.equal((await r.step({ exec: clean })).status, 'received');
  const complete = readLocalState(r.project, 7);
  assert.deepEqual(complete.passes[backer.pass].verdicts.map((v) => v.evidence), citations);
  recordPass(r.project, { pr: 7, repo: 'o/r', head: first.head, pass: 'engine:codex-local', reviewer: 'codex-local',
    findings: 0, fixed: 0, verdictsText: JSON.stringify([answer(citations[0])]) });
  assert.equal((await r.step({ exec: clean })).status, 'received');
  const withOther = readLocalState(r.project, 7);
  assert.equal(withOther.disputes.items[0].support.backers.length, 2, 'the second completion has another independently validated backer');
  const file = recordFile(r.project, 7, 'o/r');
  for (const mode of ['both withheld', 'local reversed', 'remote reversed', 'partial withheld', 'local duplicate only', 'remote duplicate only', 'other backer survives', 'unique', 'available']) {
    await t.test(mode, () => {
      const source = mode === 'other backer survives' ? withOther : complete;
      const local = structuredClone(source);
      const remote = structuredClone(source);
      if (mode === 'local duplicate only' || mode === 'unique') remote.passes[backer.pass].verdicts.pop();
      if (mode === 'remote duplicate only' || mode === 'unique') local.passes[backer.pass].verdicts.pop();
      if (mode === 'local reversed') local.passes[backer.pass].verdicts.reverse();
      if (mode === 'remote reversed') remote.passes[backer.pass].verdicts.reverse();
      writeFileSync(file, JSON.stringify(local));
      remote.revision += 100;
      const hidden = mode === 'available' ? [] : mode === 'partial withheld' ? [citations[1]] : citations;
      const post = { ...OPEN, checker: { allows: (text) => !hidden.includes(text) } };
      const comments = [{ id: 1, author_association: 'MEMBER', body: summaryBody(remote, null, 'received', post) }];
      const adopted = readRecord(r.project, 7, comments, 'o/r', OPEN.reading).state;
      assert.equal(adopted.revision, remote.revision, 'actual posted copy selected');
      assert.deepEqual(adopted.disputes.items[0].support, source.disputes.items[0].support, 'receipt survives unchanged');
      const expected = remote.passes[backer.pass].verdicts.map((v) => hidden.includes(v.evidence) && mode !== 'unique' ? undefined : v.evidence);
      if (mode === 'available' || mode === 'unique') {
        recordPass(r.project, { pr: 7, repo: 'o/r', head: first.head, pass: 'unrelated', reviewer: 'other', findings: 0, fixed: 0, remote: comments, reading: OPEN.reading });
        assert.equal(readLocalState(r.project, 7).outcome.status, 'received', 'fully available duplicate evidence remains usable');
      }
      recordPass(r.project, { pr: 7, repo: 'o/r', head: first.head, pass: backer.pass, reviewer: backer.agent,
        findings: 0, fixed: 0, verdictsText: JSON.stringify([answer(citations[0])]), remote: comments, reading: OPEN.reading });
      assert.equal(readLocalState(r.project, 7).outcome.status, mode === 'unique' ? 'received' : 'incomplete', 'withdrawal cannot borrow ambiguous backing; unchanged unique evidence preserves');
      assert.deepEqual(adopted.passes[backer.pass].verdicts.map((v) => v.evidence), expected, 'no first-match citation substitution');
      if (mode === 'other backer survives') assert.equal(adopted.passes['engine:codex-local'].verdicts[0].evidence, citations[0], 'another uniquely restored backer cannot hide the ambiguous mandatory backer');
    });
  }
});
