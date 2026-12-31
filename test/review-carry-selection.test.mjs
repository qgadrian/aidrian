import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { checkReview } from '../plugins/aidrian/lib/review/config.mjs';
import { carriedRulingsOf, evidenceOf, selectionSince } from '../plugins/aidrian/lib/review/evidence.mjs';
import { repo } from './review-run-fixture.mjs';

const CONFIG = '.aidrian/config.json';
const answer = (verdict) => ({ flow: 'booking', invariant: 'unspecified', verdict, evidence: 'src/booking/a.js:1', reason: 'it saves with no lock' });

// The files each flow covered on the ruled head, as its ruling saved them.
const COVERED = { booking: ['src/booking/a.js'], charge: ['src/pay.js'], 'harness-config': [CONFIG], gone: ['src/gone.js'] };

// The rulings that carry to the checkout's head, as the review step asks for them.
function carryContext(r, { review, harnessFiles = new Set([CONFIG]), plan = { flows: [...Object.keys(review.flows), 'harness-config'].map((id) => ({ id })) } }) {
  const checked = checkReview(review, CONFIG, []);
  return async (from, { flow = 'booking', base = 'main', covered = COVERED[flow], selectedSince = null } = {}) => {
    const given = { project: r.project, root: r.dir, head: r.git('rev-parse', 'HEAD'), baseTip: r.git('rev-parse', base), cleanEnv: process.env, review: checked, harnessFiles, plan };
    const state = { overrulings: [{ flow, invariant: 'i', head: from, by: 'Tester', ...(covered ? { covered } : {}) }] };
    return (await carriedRulingsOf({ ...given, state, selectedSince: selectedSince ?? selectionSince(given) })).length === 1;
  };
}

test('a ruling carries only past a push that leaves the flow, its definition, and its docs alone', async (t) => {
  const review = { flows: {
    booking: { files: ['src/booking/**'], invariants: 'docs/flows/booking.md', tests: ['test/booking/**'] },
    charge: { files: ['src/charge/**'], added: ['chargeCard\\('] },
  } };
  const r = repo(t, { baseConfig: { version: 1, review }, change: (write) => (write('src/booking/a.js', '1\n'), write('src/pay.js', 'const a = 1;\nchargeCard(a);\n')) });
  const ruled = r.git('rev-parse', 'HEAD');
  const carries = carryContext(r, { review });
  // Each push starts from the ruled head.
  const push = async (file, text, options) => {
    r.write(file, text);
    r.commit();
    const result = await carries(ruled, options);
    r.git('reset', '-q', '--hard', ruled);
    return result;
  };
  assert.equal(await push('src/app.js', '2\n'), true, 'a file no flow covers');
  assert.equal(await push('src/booking/b.js', '1\n'), false, 'a file the flow covers');
  assert.equal(await push('test/booking/a.test.js', '1\n'), false, 'a test of the flow');
  assert.equal(await push('docs/flows/booking.md', '# Booking\n\n## No double booking\nOne may.\n'), false, 'the invariant');
  assert.equal(await push(CONFIG, JSON.stringify({ version: 1, review: { flows: {} } })), false, 'the review config');
  assert.equal(await push('src/app.js', '2\n', { flow: 'charge' }), true);
  assert.equal(await push('src/pay.js', 'const a = 900;\nchargeCard(a);\n', { flow: 'charge' }), false, 'a covered file, though no added line selects the flow again');
  assert.equal(await push('src/app.js', '2\n', { flow: 'harness-config' }), true);
  assert.equal(await push('src/app.js', '2\n', { flow: 'gone' }), false, 'a flow the plan no longer holds');
  r.git('commit', '-q', '--amend', '-m', 'rebased');
  assert.equal(await carries(ruled), false, 'the ruled head is no ancestor');
});

test('a ruling does not carry when its covered files or the change cannot be told, or the base changed how the project is reviewed', async (t) => {
  const review = { flows: { booking: { files: ['src/booking/**'] } } };
  const r = repo(t, { baseConfig: { version: 1, review }, change: (write) => write('src/booking/a.js', '1\n') });
  const ruled = r.git('rev-parse', 'HEAD');
  r.write('src/app.js', '2\n');
  r.commit();
  const carries = carryContext(r, { review });
  assert.equal(await carries(ruled), true);
  assert.equal(await carries(ruled.slice(0, 10)), false, 'a short name');
  for (const covered of [null, 'src/**']) assert.equal(await carries(ruled, { covered }), false, 'no list of the covered files');
  assert.equal(await carries(ruled, { selectedSince: async () => { throw new Error('git failed'); } }), false, 'a selection that fails');
  r.git('switch', '-q', 'main');
  r.write('src/other.js', '1\n');
  r.commit();
  r.git('switch', '-q', 'feat');
  assert.equal(await carries(ruled), true, 'a base that moved elsewhere');
  r.git('switch', '-q', 'main');
  r.write(CONFIG, JSON.stringify({ version: 1, review: { flows: { ...review.flows, booking: { files: ['src/**'] } } } }));
  r.commit();
  r.git('switch', '-q', 'feat');
  assert.equal(await carries(ruled), false, 'a base that changed the flow');
});

test('a carried ruling answers the violated verdicts it was made on alone, beside another reviewer`s evidence, and a judge`s needs both switches', (t) => {
  const r = repo(t, { change: (write) => write('src/booking/a.js', '1\n') });
  const ruled = r.git('rev-parse', 'HEAD');
  r.write('src/app.js', '2\n');
  const head = r.commit();
  const flow = { id: 'booking', files: ['src/booking/a.js'], invariants: [{ id: 'unspecified' }] };
  const answers = ['a'.repeat(16)];
  const violated = { head: ruled, recording: answers[0], verdicts: [answer('violated')] };
  // The readers of a head where pass a recorded `a`, b holds with evidence `holds`, and the ruling `more` changes carries.
  const read = ({ a = violated, holds = 'src/booking/a.js:1', more = {}, allow = true, local = 'on', planCommand = null, scope = null } = {}) => {
    const ruling = { flow: 'booking', invariant: 'unspecified', head: ruled, by: 'Tester', answers, ...more };
    const results = { a, b: { head, verdicts: [{ ...answer('holds'), evidence: holds }] } };
    return evidenceOf({
      project: { ...r.project, localUnattendedSignoff: local }, root: r.dir, n: 7, repo: 'o/r', head, forge: r.forge, manifest: null, scope,
      review: { unattendedSignoff: { allow }, planCommand }, state: { overrulings: [ruling], acceptances: [ruling], passes: results }, plan: { flows: [flow] },
      passes: ['a', 'b'].map((id) => ({ id, reviewer: id, flows: ['booking'] })), resultFor: (pass) => results[pass.id], carriedRulings: [ruling],
    });
  };
  const open = (options) => read(options).flowStatus(flow).open;
  assert.deepEqual(open(), []);
  assert.deepEqual(open({ holds: 'src/gone.js:1' }), ['unspecified'], 'the ruling never stands alone');
  assert.deepEqual(open({ a: { ...violated, recording: 'b'.repeat(16) } }), ['unspecified'], 'the same words recorded again');
  assert.deepEqual(open({ more: { answers: undefined } }), ['unspecified'], 'a ruling an older release wrote');
  const own = { head, covered: null };
  assert.deepEqual(open({ more: own }), [], 'a ruling of this very head');
  assert.deepEqual(open({ more: own, a: { ...violated, recording: 'b'.repeat(16) } }), ['unspecified'], 'its verdict recorded again after the ruling, or while it was written');
  for (const useless of [[], 'e'.repeat(64)]) assert.deepEqual(open({ more: { ...own, answers: useless } }), ['unspecified'], 'a copy that withheld an id, or a digest');
  assert.deepEqual(open({ more: { ...own, answers: undefined } }), [], 'one an older release wrote on this head');
  const old = { ...violated, recording: undefined };
  assert.deepEqual(open({ a: old }), ['unspecified'], 'a result an older release recorded');
  assert.deepEqual(read({ a: { head, verdicts: [] }, holds: 'src/gone.js:1' }).flowStatus(flow).unverified, ['unspecified'], 'an acceptance of the earlier head closes nothing');
  const judge = { by: 'judge:code-reviewer' };
  assert.deepEqual(open({ more: judge }), []);
  assert.deepEqual(open({ more: judge, allow: false }), ['unspecified'], 'the team switch is off');
  assert.deepEqual(open({ more: judge, local: 'off' }), ['unspecified'], 'this machine`s switch is off');
  // What a dispute saves for a ruling on it.
  const saved = (options) => read({ more: { answers: undefined }, ...options }).disputesOf(flow);
  const entry = { flow: 'booking', invariant: 'unspecified', support: {
    version: 1, inputs: [{ pass: 'a', reviewer: 'a', head: ruled }, { pass: 'b', reviewer: 'b', head }],
    backers: [{ pass: 'b', verdict: 'holds' }],
  } };
  assert.deepEqual(read().disputesOf(flow), [{ ...entry, carried_from: ruled }]);
  assert.deepEqual(saved(), [{ ...entry, answers, covered: flow.files }]);
  assert.deepEqual(read({ more: own }).disputesOf(flow), [{ ...entry, answers, covered: flow.files }], 'settled here, so carried from nowhere');
  for (const unknown of [{ planCommand: 'node plan.mjs' }, { scope: {} }]) assert.deepEqual(saved(unknown), [{ ...entry, answers, covered: null }], 'the plan cannot tell every file');
});
