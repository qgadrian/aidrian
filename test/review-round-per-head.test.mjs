// A review round per reviewed head: a pass `aidrian pr attest` records on a new head opens that head's round, whether
// or not a step dispatched it there (#546).
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { reviewedBefore } from '../plugins/aidrian/lib/review/dispatch.mjs';
import { recordPass } from '../plugins/aidrian/lib/review/run.mjs';
import { readLocalState } from '../plugins/aidrian/lib/review/state.mjs';
import { capProblem } from '../plugins/aidrian/lib/review/waiver.mjs';
import { clean, found, repo } from './review-run-fixture.mjs';

// A repository whose booking flow the code-reviewer agent reviews, with a cap of `maxReviewRounds`.
const booking = (t, github) => repo(t, { baseConfig: { version: 1, github, review: { flows: { booking: { files: ['src/booking/**'] } } } }, change: (write) => write('src/booking/a.js', 'export const a = 0;\n') });
const push = (r, k) => (r.write('src/booking/a.js', `export const a = ${k};\n`), r.commit(`fix ${k}`));
const attest = (r, pass, head) => recordPass(r.project, { pr: 7, repo: 'o/r', pass, head, reviewer: 'code-reviewer', findings: 1, fixed: 0 });

test('passes on three heads, each dispatched by a step, are three rounds', async (t) => {
  const r = booking(t, { maxReviewRounds: 10 });
  const rounds = [];
  for (let k = 1; k <= 3; k += 1) {
    const step = await r.step({ exec: clean });
    assert.equal(step.status, 'dispatch');
    attest(r, step.dispatch[0].pass, step.head);
    const judged = await r.step({ exec: clean });
    assert.equal(judged.round_kept, undefined, 'a code change keeps no round');
    rounds.push(judged.round);
    push(r, k);
  }
  assert.deepEqual(rounds, [1, 2, 3]);
  assert.equal(readLocalState(r.project, 7).rounds.length, 3);
});

test('seven passes attested on seven heads with no step between are seven rounds', async (t) => {
  const r = booking(t, { maxReviewRounds: 10 });
  const first = await r.step({ exec: clean });
  const pass = first.dispatch[0].pass;
  const rounds = [];
  let head = first.head;
  for (let k = 1; k <= 7; k += 1) {
    attest(r, pass, head);
    const judged = await r.step({ exec: clean });
    assert.equal(judged.status, 'fix_required');
    rounds.push(judged.round);
    head = push(r, k);
  }
  assert.deepEqual(rounds, [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(readLocalState(r.project, 7).rounds.map((round) => round.quiet), Array(7).fill(undefined), 'no round was kept');
});

test('a pass attested on a head past the cap stops at the cap', async (t) => {
  const r = booking(t, { maxReviewRounds: 2, extraRounds: 'off' });
  const first = await r.step({ exec: clean });
  const pass = first.dispatch[0].pass;
  attest(r, pass, first.head);
  assert.equal((await r.step({ exec: clean })).round, 1);
  attest(r, pass, push(r, 1));
  const second = await r.step({ exec: clean });
  assert.deepEqual([second.status, second.round], ['round_limit', 2], 'round 2 is the last: its finding needs a fix past the cap');
  attest(r, pass, push(r, 2));
  const third = await r.step({ exec: clean });
  assert.deepEqual([third.status, third.round, readLocalState(r.project, 7).rounds.length], ['round_limit', 2, 2]);
});

const crashed = async () => ({ status: 'failed', reason: 'crashed' });
// Booking's code-reviewer pass attested clean on `head`, its flow's one invariant held.
const holds = JSON.stringify([{ flow: 'booking', invariant: 'unspecified', verdict: 'holds', evidence: 'src/booking/a.js:1' }]);
const attestClean = (r, pass, head) => recordPass(r.project, { pr: 7, repo: 'o/r', pass, head, reviewer: 'code-reviewer', findings: 0, fixed: 0, verdictsText: holds });

// Booking's code-reviewer pass is dispatched and attested clean on the first head, and the engine's pass of every file
// passes there. A comment push outside the flow is quiet, and the code-reviewer pass is attested clean on it.
test('a quiet push with a pass attested on it keeps the round on its head when another pass fails', async (t) => {
  const r = booking(t, { maxReviewRounds: 10 });
  const first = await r.step({ exec: clean });
  const pass = first.dispatch[0].pass;
  attestClean(r, pass, first.head);
  const judged = await r.step({ exec: clean });
  assert.deepEqual([judged.status, judged.round], ['received', 1]);
  r.write('src/app.js', '// the app number\nexport const app = 1;\n');
  const pushed = r.commit('a comment');
  attestClean(r, pass, pushed);
  const failed = await r.step({ exec: crashed });
  assert.deepEqual([failed.status, failed.round, failed.round_kept?.from], ['incomplete', 1, first.head], 'the output still names the kept round');
  const [round, ...more] = readLocalState(r.project, 7).rounds;
  assert.deepEqual([round.head, round.quiet?.map((each) => each.from), more.length], [pushed, [first.head], 0], 'the attested pass is a review of the new head');
});

// The earlier head stays on record in the round's `quiet` list alone: the engine's pass first runs once the code-reviewer
// pass is attested on the pushed head, and that attest replaced the only result of the first head.
test('after a quiet push, a stage that first runs on the new head is still told of the earlier one', async (t) => {
  const r = booking(t, { maxReviewRounds: 10 });
  const first = await r.step({ exec: clean });
  const pass = first.dispatch[0].pass;
  attest(r, pass, first.head);
  r.write('src/app.js', '// the app number\nexport const app = 1;\n');
  const pushed = r.commit('a comment');
  assert.equal((await r.step({ exec: clean })).dispatch[0].pass, pass, 'its open finding runs it again');
  attestClean(r, pass, pushed);
  const { rounds, passes } = readLocalState(r.project, 7);
  assert.deepEqual([rounds.map((round) => [round.head, round.quiet.map((each) => each.from)]), Object.values(passes).map((each) => each.head)], [[[pushed, [first.head]]], [pushed]]);
  const inputs = [];
  await r.step({ exec: async (reviewer, input) => (inputs.push(input), clean(reviewer, input)) });
  assert.deepEqual(inputs.map((input) => [input.context, input.mergeBase]), [['full', r.git('merge-base', 'main', 'HEAD')]]);
});

test('a saved round whose quiet list is malformed names no earlier head, and stops nothing', () => {
  for (const quiet of [{}, [null], [{}]]) assert.equal(reviewedBefore({ rounds: [{ head: 'b', quiet }], passes: {} }, 'b'), false);
  assert.equal(reviewedBefore({ rounds: [{ head: 'b', quiet: [null, { from: 'a' }] }], passes: {} }, 'b'), true);
});

test('a pass attested before any step ran makes the next head a later one', async (t) => {
  const r = booking(t, { maxReviewRounds: 10 });
  attest(r, 'flow:booking:code-reviewer', r.git('rev-parse', 'HEAD'));
  push(r, 1);
  const step = await r.step({ exec: clean });
  assert.deepEqual([step.round, step.dispatch[0].mergeBase], [1, r.git('merge-base', 'main', 'HEAD')]);
});

// A plan command's one stage of two exec passes of two files. An exec pass is never dispatched, so its attest records
// no file list, and the step does not use that result for a pass with one: the pass runs again.
test('a pass attested on a head with other file coverage gives the round back when another pass fails', async (t) => {
  const planner = "let s='';const F=['docs/guide.md','src/app.js'];process.stdin.on('data',c=>s+=c).on('end',()=>console.log(JSON.stringify({depth:'single',stages:[{name:'independent',passes:[{id:'extra:lint',reviewer:'lint',kind:'exec',files:F},{id:'extra:types',reviewer:'types',kind:'exec',files:F}]}]})))";
  const reviewer = { kind: 'exec', command: ['node', 'scripts/lint.mjs'], stage: 'independent' };
  const r = repo(t, {
    baseConfig: { version: 1, review: { planCommand: 'node scripts/plan.mjs', reviewers: { lint: reviewer, types: reviewer } } },
    baseFiles: { 'scripts/plan.mjs': planner, 'scripts/lint.mjs': '\n' },
    change: (write) => write('src/app.js', 'export const app = 2;\n'),
  });
  const first = await r.step({ exec: clean });
  assert.deepEqual([first.status, first.round], ['received', 1]);
  r.write('src/app.js', 'export const app = 3;\n');
  const pushed = r.commit('a fix');
  recordPass(r.project, { pr: 7, repo: 'o/r', pass: 'extra:lint', head: pushed, reviewer: 'lint', findings: 0, fixed: 0 });
  assert.equal(readLocalState(r.project, 7).passes['extra:lint'].files, null, 'the attested result covers no file list');
  const failed = await r.step({ exec: crashed });
  assert.equal(failed.status, 'incomplete');
  assert.deepEqual(readLocalState(r.project, 7).rounds.map((round) => round.head), [first.head], 'no usable result on the new head: no round opens');
});

// Round 2 of 2 stops at the cap on a medium finding of the engine's pass, a cause a waiver can pass. A pass attested
// count-only on the next head is that head's own cause, past the cap, and a later head nothing reviewed inherits
// neither.
test('past the cap, a count-only result attested on a new head is its own cap cause, which no waiver passes', async (t) => {
  const r = booking(t, { maxReviewRounds: 2, extraRounds: 'off' });
  const medium = { file: 'src/booking/a.js', line: 1, title: 'off by one', body: 'x', severity: 'medium' };
  const first = await r.step({ exec: clean });
  const pass = first.dispatch[0].pass;
  attestClean(r, pass, first.head);
  assert.equal((await r.step({ exec: async () => found(medium) })).status, 'fix_required');
  const second = push(r, 1);
  assert.equal((await r.step({ exec: async () => found(medium) })).status, 'dispatch');
  attestClean(r, pass, second);
  const capped = await r.step({ exec: clean });
  assert.deepEqual([capped.status, capped.round, capped.cap?.reviewed, capProblem(readLocalState(r.project, 7), second)], ['round_limit', 2, second, null], 'round 2 stops on a waivable cause');
  const waivable = readLocalState(r.project, 7).rounds.at(-1).cap;
  // A push no pass reviewed inherits round 2's cause, on every step on that head.
  const unreviewedFix = push(r, 2);
  for (const call of ['first', 'retry']) {
    const inherited = await r.step({ exec: clean });
    const kept = readLocalState(r.project, 7);
    assert.deepEqual([inherited.status, inherited.cap?.head, inherited.cap?.reviewed, capProblem(kept, unreviewedFix), kept.rounds.at(-1).cap], ['round_limit', unreviewedFix, second, null, waivable], `${call} step on the unreviewed head`);
  }
  const third = push(r, 3);
  attest(r, pass, third);
  const past = await r.step({ exec: clean });
  assert.deepEqual([past.status, past.round, past.cap?.reviewed, past.cap?.itemized, past.cap?.counted], ['round_limit', 2, third, false, 1], 'the cause is the new head\'s count-only result');
  assert.deepEqual([past.cap?.past_cap, past.cap?.unsigned], [true, null]);
  assert.match(capProblem(readLocalState(r.project, 7), third), /past the cap judged this head by attested results alone/u);
  assert.equal(readLocalState(r.project, 7).rounds.at(-1).cap.head, third, 'the cause of the head past the cap replaces round 2\'s');
  const fourth = push(r, 4);
  const unreviewed = await r.step({ exec: clean });
  assert.deepEqual([unreviewed.status, unreviewed.cap?.head, unreviewed.cap?.unsigned], ['round_limit', fourth, null], 'round 2\'s waivable cause is gone');
  assert.ok(capProblem(readLocalState(r.project, 7), fourth), 'a head nothing reviewed is never waived');
});

// The review bot's case: the cap stops round 1 of 1 on a failing check of the flow. Past the cap the step reads no
// check, so a head whose every pass is attested clean, its invariant held, is still never waived.
test('past the cap, a head attested clean with a failing flow check is never waived', async (t) => {
  const flows = { booking: { files: ['src/booking/**'], checks: ['booking-test'] } };
  const r = repo(t, { baseConfig: { version: 1, github: { maxReviewRounds: 1, extraRounds: 'off' }, review: { engine: 'self', flows } }, change: (write) => write('src/booking/a.js', 'export const a = 0;\n') });
  r.forge.checkRuns = () => [{ name: 'booking-test', status: 'completed', conclusion: 'failure' }];
  const first = await r.step({ exec: clean });
  const passes = first.dispatch.map((each) => each.pass);
  for (const pass of passes) attestClean(r, pass, first.head);
  const capped = await r.step({ exec: clean });
  assert.deepEqual([capped.status, capped.cap?.checks_failing], ['round_limit', 1]);
  const next = push(r, 1);
  for (const pass of passes) attestClean(r, pass, next);
  const past = await r.step({ exec: clean });
  assert.deepEqual([past.status, past.cap?.head, past.cap?.past_cap], ['round_limit', next, true]);
  assert.match(capProblem(readLocalState(r.project, 7), next), /past the cap judged this head by attested results alone/u);
});
