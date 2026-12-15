import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { checkReview } from '../plugins/aidrian/lib/review/config.mjs';
import { carriedRulingsOf, evidenceOf, selectionSince } from '../plugins/aidrian/lib/review/evidence.mjs';
import { repo } from './review-run-fixture.mjs';

const CONFIG = '.aidrian/config.json';
const answer = (verdict) => ({ flow: 'booking', invariant: 'unspecified', verdict, evidence: 'src/booking/a.js:1', reason: 'it saves with no lock' });

// The rulings that carry to the checkout's head, as the review step asks for them.
function carryContext(r, { review, harnessFiles = new Set([CONFIG]), plan = { flows: [...Object.keys(review.flows), 'harness-config'].map((id) => ({ id })) } }) {
  const checked = checkReview(review, CONFIG, []);
  return async (from, { flow = 'booking', base = 'main', planCommand = null, selectedSince = null } = {}) => {
    const inForce = { ...checked, planCommand };
    const given = { project: r.project, root: r.dir, head: r.git('rev-parse', 'HEAD'), baseTip: r.git('rev-parse', base), cleanEnv: process.env, review: inForce, harnessFiles, plan };
    const state = { overrulings: [{ flow, invariant: 'i', head: from, by: 'Tester' }] };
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

test('a ruling does not carry when its cover or the change cannot be told, or the base changed how the project is reviewed', async (t) => {
  const review = { flows: { booking: { files: ['src/booking/**'] }, named: { files: ['src/named/**'] } } };
  const r = repo(t, { baseConfig: { version: 1, review }, change: (write) => write('src/booking/a.js', '1\n') });
  const ruled = r.git('rev-parse', 'HEAD');
  r.write('src/app.js', '2\n');
  r.commit();
  const carries = carryContext(r, { review });
  assert.equal(await carries(ruled), true);
  assert.equal(await carries(ruled.slice(0, 10)), false, 'a short name');
  assert.equal(await carries(ruled, { flow: 'named' }), false, 'a flow nothing selected on the ruled head');
  assert.equal(await carries(ruled, { selectedSince: async () => { throw new Error('git failed'); } }), false, 'a selection that fails');
  const planCommand = `echo '{"depth":"none","stages":[],"flows":[]}'`;
  for (const flow of ['booking', 'harness-config']) assert.equal(await carries(ruled, { flow, planCommand }), false, `a plan command may have added files to ${flow}`);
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

test('a carried ruling needs the other reviewer`s evidence, and a judge`s both switches; an acceptance never carries', (t) => {
  const r = repo(t, { change: (write) => write('src/booking/a.js', '1\n') });
  const ruled = r.git('rev-parse', 'HEAD');
  r.write('src/app.js', '2\n');
  const head = r.commit();
  const flow = { id: 'booking', invariants: [{ id: 'unspecified' }] };
  const status = ({ by = 'Tester', holds = 'src/booking/a.js:1', violatedAt = ruled, recorded = '2026-01-01T00:00:00.000Z', ruledOn = '2026-01-01T00:00:01.000Z', verdict = 'violated', allow = true, local = 'on' } = {}) => {
    const ruling = { flow: 'booking', invariant: 'unspecified', head: ruled, by, at: ruledOn };
    const results = {
      a: { head: violatedAt, at: recorded, verdicts: [answer(verdict)] },
      b: { head, verdicts: [{ ...answer('holds'), evidence: holds }] },
    };
    return evidenceOf({
      project: { ...r.project, localUnattendedSignoff: local }, root: r.dir, n: 7, repo: 'o/r', head, forge: r.forge, manifest: null,
      review: { unattendedSignoff: { allow } }, state: { overrulings: [ruling], acceptances: [ruling] }, plan: { flows: [flow] },
      passes: ['a', 'b'].map((id) => ({ id, reviewer: id, flows: ['booking'] })), resultFor: (pass) => results[pass.id], carriedRulings: [ruling],
    }).flowStatus(flow);
  };
  assert.equal(status().signed, true);
  assert.deepEqual(status({ holds: 'src/gone.js:1' }).open, ['unspecified'], 'the ruling never stands alone');
  assert.deepEqual(status({ violatedAt: head }).open, ['unspecified'], 'a verdict of a later head');
  assert.deepEqual(status({ recorded: '2026-01-01T00:00:02.000Z' }).open, ['unspecified'], 'a verdict recorded on the ruled head after the ruling');
  assert.deepEqual(status({ recorded: null }).open, ['unspecified'], 'a verdict with no time');
  assert.deepEqual(status({ ruledOn: null }).open, ['unspecified'], 'a ruling with no time');
  assert.deepEqual(status({ verdict: 'cannot_verify', holds: 'src/gone.js:1' }).unverified, ['unspecified'], 'an acceptance of the earlier head closes nothing');
  const judge = 'judge:code-reviewer';
  assert.equal(status({ by: judge }).signed, true);
  assert.deepEqual(status({ by: judge, allow: false }).open, ['unspecified'], 'the team switch is off');
  assert.deepEqual(status({ by: judge, local: 'off' }).open, ['unspecified'], 'this machine`s switch is off');
});
