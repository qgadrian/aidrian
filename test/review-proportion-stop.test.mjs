// The proportion stop (plugins/aidrian/lib/review/proportion.mjs, docs/review.md#the-proportion-stop): under full
// autonomy, a round that raised § Proportion and left open only findings outside the files the pull request first
// changed, each medium or lower and none a security finding or the review bot's, stops the review on that head with
// `round_limit`, its cap marked `proportion`, so the round cap's floor files the overflow. Anything else keeps
// `fix_required`. Temporary repositories come from the review-run fixture; the forge is a stand-in.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { FILED_CEILING, fileableAtCap } from '../plugins/aidrian/lib/review/round-cap-filed.mjs';
import { OVERFLOW_CEILING, overflowSplit } from '../plugins/aidrian/lib/review/proportion.mjs';
import { readLocalState } from '../plugins/aidrian/lib/review/state.mjs';
import { capProblem, waiverKind } from '../plugins/aidrian/lib/review/waiver.mjs';
import { finding, found, repo, scripted } from './review-run-fixture.mjs';

const ALLOW = { autonomy: { full: { allow: true } } };
const baseConfig = { version: 1, github: { maxReviewRounds: 6, extraRounds: 'off' }, ...ALLOW };
const src = (n) => `export const app = ${n};\n${'// pad\n'.repeat(29)}`;
// A fix past half of what the pull request first added, so round 2 raises `bloating`.
const grown = () => `export const app = 2;\n${[...Array(60).keys()].map((i) => `export const n${i} = ${i};`).join('\n')}\n`;
const outside = (more = {}) => ({ file: 'src/other.js', line: 3, title: 'the other module logs too much', body: 'x', severity: 'medium', ...more });
const inside = { file: 'src/app.js', line: 20, title: 'the name reads as a number', body: 'x', severity: 'medium' };

// A repository whose base branch allows full autonomy, served by the forge as GitHub does, with this machine's switch
// `local` (`on` by default, `off` to keep it off).
function stopRepo(t, { local = 'on' } = {}) {
  // process-proof: the stop reads which files the pull request first changed, and each fix's size, from git commits.
  const r = repo(t, { baseConfig, change: (write) => write('src/app.js', src(2)) });
  writeFileSync(path.join(r.dir, '.git/info/exclude'), '.aidrian.local.json\n');
  writeFileSync(path.join(r.dir, '.aidrian.local.json'), JSON.stringify({ autonomy: { full: { enabled: local === 'on' } } }));
  Object.assign(r.forge, {
    repository: () => ({ default_branch: 'main' }),
    contents: (_repo, file) => {
      if (file !== '.aidrian/config.json') throw Object.assign(new Error('gh: Not Found (HTTP 404)'), { stderr: 'gh: Not Found (HTTP 404)' });
      return { type: 'file', encoding: 'base64', content: Buffer.from(JSON.stringify(baseConfig)).toString('base64') };
    },
  });
  return r;
}

// Round 1 on the change, then a push past half of it that also reaches into src/other.js, a file the change never
// touched at first (a reviewer records a finding's file only inside the diff), reviewed as round 2 with `second`.
async function twoRounds(r, second) {
  const seen = scripted(found(finding), found(...second));
  const first = await r.step({ exec: seen.exec });
  r.write('src/app.js', grown());
  r.write('src/other.js', 'export const other = 1;\n// log\n// log\n');
  const head = r.commit();
  return { first, second: await r.step({ exec: seen.exec }), head, seen };
}

test('under full autonomy, a raised round that left only overflow stops the review with round_limit, for the round cap floor to file', async (t) => {
  // process-proof: two pushed heads whose fix outgrew the change, the second round finding only a medium finding in a file the change never touched.
  const r = stopRepo(t);
  const { first, second, head } = await twoRounds(r, [outside()]);
  assert.equal(first.status, 'fix_required');
  assert.equal(second.status, 'round_limit', JSON.stringify(second.proportion ?? second.proportion_stop));
  assert.equal(second.round, 2, 'the stop comes before github.maxReviewRounds');
  assert.deepEqual(second.proportion_stop.raised, ['bloating']);
  assert.equal(second.proportion_stop.overflow.length, 1);
  assert.equal(second.raise, undefined, 'no raise of the cap is asked: a push opens the next round');
  const state = readLocalState(r.project, 7, 'o/r');
  assert.equal(state.outcome.cap.proportion, true, 'the outcome\'s cause is marked');
  assert.equal(state.rounds.at(-1).cap?.proportion, undefined, 'the round keeps the cause unmarked, so no later cap inherits it');
  assert.deepEqual(fileableAtCap(state, head), { ok: true, ids: second.proportion_stop.overflow }, 'the round cap floor may file exactly the overflow');
  assert.equal(waiverKind(state, head), 'round_cap');
  assert.match(capProblem(state, head), /proportion stop/u, 'no judge\'s verdict decides it');
  assert.equal(second.waiver?.may ?? false, false);
});

test('with full autonomy off, the raised round stays fix_required and reports no stop', async (t) => {
  const r = stopRepo(t, { local: 'off' });
  const { second } = await twoRounds(r, [outside()]);
  assert.equal(second.status, 'fix_required');
  assert.deepEqual(second.proportion.raised, ['bloating']);
  assert.equal(second.proportion.stop, undefined, '§ Proportion\'s scope decision stands as before');
});

test('a finding in the files the pull request first changed is fixed first: the round stays fix_required and names both halves', async (t) => {
  const r = stopRepo(t);
  const { second } = await twoRounds(r, [outside(), inside]);
  assert.equal(second.status, 'fix_required');
  assert.equal(second.proportion.stop.overflow.length, 1);
  assert.equal(second.proportion.stop.fix.length, 1);
  assert.notDeepEqual(second.proportion.stop.overflow, second.proportion.stop.fix);
});

for (const [name, more] of [['high', { severity: 'high' }], ['critical', { severity: 'critical' }], ['security', { security: true }], ['unknown severity', { severity: 'severe' }]]) {
  test(`a ${name} finding outside the files the pull request first changed is never filed by the stop`, async (t) => {
    const r = stopRepo(t);
    const { second } = await twoRounds(r, [outside(more)]);
    assert.equal(second.status, 'fix_required');
    assert.deepEqual(second.proportion.stop.overflow, []);
    assert.equal(second.proportion.stop.fix.length + second.proportion.stop.unnamed, 1);
  });
}

test('a round that raised nothing is no stop, whatever sits outside the files', async (t) => {
  const r = stopRepo(t);
  const seen = scripted(found(finding), found(outside()));
  await r.step({ exec: seen.exec });
  r.write('src/app.js', src(3));
  r.write('src/other.js', 'export const other = 1;\n// log\n// log\n');
  r.commit();
  const second = await r.step({ exec: seen.exec });
  assert.deepEqual([second.status, second.proportion.raised, second.proportion.stop], ['fix_required', [], undefined]);
});

test('a push after the stop opens the next round as before the cap', async (t) => {
  const r = stopRepo(t);
  const { second, seen } = await twoRounds(r, [outside()]);
  assert.equal(second.status, 'round_limit');
  const again = await r.step({ exec: seen.exec });
  assert.equal(again.status, 'round_limit', 'the step on the same head stops the same way');
  r.write('src/app.js', `${grown()}export const more = 1;\n`);
  r.commit();
  const third = await r.step({ exec: scripted(found(inside)).exec });
  assert.deepEqual([third.status, third.round], ['fix_required', 3]);
});

test('overflowSplit files only a listed finding of an id, outside the first files, medium or lower, no security and not the bot\'s', () => {
  const at = (findings, more = {}) => ({ pass: 'local', reviewer: 'codex', open: findings.length, findings, ...more });
  const f = (id, more = {}) => ({ id, file: 'src/other.js', line: 1, title: id, severity: 'medium', state: 'open', ...more });
  const original = ['src/app.js'];
  assert.deepEqual(overflowSplit([at([f('R2-1'), f('R2-2', { severity: 'low' })])], original), { overflow: ['R2-1', 'R2-2'], fix: [], unnamed: 0 });
  assert.deepEqual(overflowSplit([at([f('R2-1', { file: 'src/app.js' })])], original).fix, ['R2-1'], 'in the first files');
  assert.deepEqual(overflowSplit([at([f('R2-1', { file: null })])], original).fix, ['R2-1'], 'no file');
  assert.deepEqual(overflowSplit([at([f(undefined)])], original), { overflow: [], fix: [], unnamed: 1 }, 'no id');
  assert.deepEqual(overflowSplit([at([f('R2-1')])], null).fix, ['R2-1'], 'first files unknown');
  assert.deepEqual(overflowSplit([at([f('R2-1', { severity: 'high' })])], original).fix, ['R2-1']);
  assert.deepEqual(overflowSplit([at([f('R2-1', { security: true })])], original).fix, ['R2-1']);
  assert.deepEqual(overflowSplit([at([f('R2-1')], { reviewer: 'bot' })], original, { remote: (entry) => entry.reviewer === 'bot' }).fix, ['R2-1'], 'the review bot\'s');
  assert.deepEqual(overflowSplit([at([f('R2-1')], { holds_finding: true })], original).fix, ['R2-1'], 'a pass that holds a finding of its own');
  assert.deepEqual(overflowSplit([at([f('R2-1')], { pass: 'sec' })], original, { securityPass: (id) => id === 'sec' }).fix, ['R2-1'], 'a security pass');
  assert.deepEqual(overflowSplit([{ pass: 'local', reviewer: 'codex', open: 2, findings: null }], original), { overflow: [], fix: [], unnamed: 2 }, 'counted, not listed');
  assert.deepEqual(overflowSplit([at([f('R2-1')], { open: 2 })], original).unnamed, 1, 'a count past the list');
});

test('the stop files nothing above the round cap floor\'s ceiling, and no setting moves it', () => {
  assert.equal(OVERFLOW_CEILING, FILED_CEILING);
  assert.equal(OVERFLOW_CEILING, 'medium');
});

test('no judge\'s verdict takes a proportion cap, and a plain cap is judged as before', () => {
  const head = 'a'.repeat(40);
  const cap = { head, reviewed: head, items: [], counted: 0, itemized: true, unrun: [], waiting: [], unsigned: [], flows: [], tests_removed: [], checks_failing: 0, bot: false, human: [] };
  const state = (more) => ({ outcome: { status: 'round_limit', head, at: '2026-12-01T00:00:00.000Z', cap: { ...cap, ...more } } });
  assert.match(capProblem(state({ proportion: true }), head), /proportion stop/u);
  assert.doesNotMatch(String(capProblem(state({}), head)), /proportion stop/u);
});

test('a stage of only overflow is passed on, so the review bot reviews the head too, and its own finding keeps fix_required', async (t) => {
  // process-proof: the local pass and the review bot's stage both run on the pushed head before the stop decides.
  const approve = async ({ head }) => ({ status: 'received', head_sha: head, signal: { kind: 'review', state: 'APPROVED', line_comments: 0 } });
  const holds = async ({ head }) => ({ status: 'received', head_sha: head, signal: { kind: 'review', line_comments: 1 } });
  for (const [bot, status] of [[approve, 'round_limit'], [holds, 'fix_required']]) {
    const r = stopRepo(t);
    const seen = scripted(found(finding), found(outside()));
    await r.step({ exec: seen.exec, awaitBot: approve }, { withBot: true });
    r.write('src/app.js', grown());
    r.write('src/other.js', 'export const other = 1;\n// log\n// log\n');
    r.commit();
    const out = await r.step({ exec: seen.exec, awaitBot: bot }, { withBot: true });
    assert.equal(out.status, status, JSON.stringify({ stage: out.stage, open: out.open, proportion: out.proportion }));
    if (status === 'round_limit') assert.equal(out.cap.unrun.length + out.cap.waiting.length, 0, 'every pass reviewed the head');
    else {
      assert.ok(out.open.some((each) => each.findings?.some((f) => f.file === 'src/other.js')), 'the overflow stays in the list');
      assert.ok(out.proportion.stop.unnamed + out.proportion.stop.fix.length > 0, 'the bot\'s finding is fixed, never filed');
    }
  }
});
