// The proportion stop (plugins/aidrian/lib/review/proportion.mjs, docs/review.md#the-proportion-stop): under full
// autonomy or the team's auto-merge consent, a round that raised § Proportion and left open only findings outside the files the pull request first
// changed, each medium or lower and none a security finding or the review bot's, stops the review on that head with
// `round_limit`, its cap marked `proportion`, so the round cap's floor files the overflow. Anything else keeps
// `fix_required`. Temporary repositories come from the review-run fixture; the forge is a stand-in.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { loadConfig } from '../plugins/aidrian/lib/config.mjs';
import { homeInbox, lessons } from '../plugins/aidrian/lib/lesson-inbox.mjs';
import { buildHistory } from '../plugins/aidrian/lib/review/extension.mjs';
import { FILED_CEILING, fileableAtCap } from '../plugins/aidrian/lib/review/round-cap-filed.mjs';
import { OVERFLOW_CEILING, overflowBase, overflowSplit } from '../plugins/aidrian/lib/review/proportion.mjs';
import { proportionStop } from '../plugins/aidrian/lib/review/run.mjs';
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

// A repository whose base branch allows full autonomy, or `config`, served by the forge as GitHub does, with this
// machine's switch `local` (`on` by default, `off` to keep it off).
function stopRepo(t, { local = 'on', config = baseConfig, change = (write) => write('src/app.js', src(2)), baseFiles = {} } = {}) {
  // process-proof: the stop reads which files the pull request first changed, and each fix's size, from git commits.
  const r = repo(t, { baseConfig: config, change, baseFiles });
  writeFileSync(path.join(r.dir, '.git/info/exclude'), '.aidrian.local.json\n');
  writeFileSync(path.join(r.dir, '.aidrian.local.json'), JSON.stringify({ autonomy: { full: { enabled: local === 'on' } } }));
  Object.assign(r.forge, {
    repository: () => ({ default_branch: 'main' }),
    contents: (_repo, file) => {
      if (file !== '.aidrian/config.json') throw Object.assign(new Error('gh: Not Found (HTTP 404)'), { stderr: 'gh: Not Found (HTTP 404)' });
      return { type: 'file', encoding: 'base64', content: Buffer.from(JSON.stringify(config)).toString('base64') };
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

test('with full autonomy off and no auto-merge consent, the raised round stays fix_required and reports no stop', async (t) => {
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

// The team's auto-merge consent, with no full autonomy anywhere: the residual floor's consent, which the stop reads too.
const AUTO_MERGE = { version: 1, github: { maxReviewRounds: 6, extraRounds: 'off', autoMerge: { allow: true } } };

test('the team\'s auto-merge consent stands in for full autonomy at the proportion stop', async (t) => {
  const r = stopRepo(t, { local: 'off', config: AUTO_MERGE });
  const { second, head } = await twoRounds(r, [outside()]);
  assert.equal(second.status, 'round_limit', JSON.stringify(second.proportion));
  const state = readLocalState(r.project, 7, 'o/r');
  assert.deepEqual(fileableAtCap(state, head), { ok: true, ids: second.proportion_stop.overflow });
  const refused = stopRepo(t, { local: 'off', config: { ...AUTO_MERGE, github: { ...AUTO_MERGE.github, autoMerge: { allow: false } } } });
  assert.equal((await twoRounds(refused, [outside()])).second.status, 'fix_required', 'neither consent: no stop');
});

test('a stop that is no bot round limit records no round-limit lesson', async (t) => {
  // process-proof: `aidrian pr review` as the CLI runs it, whose round_limit writes the lesson, over two pushed heads.
  const r = stopRepo(t);
  const seen = scripted(found(finding), found(outside()));
  await r.step({ exec: seen.exec });
  r.write('src/app.js', grown());
  r.write('src/other.js', 'export const other = 1;\n// log\n// log\n');
  r.commit();
  const { code, out } = await r.cli({ exec: seen.exec });
  assert.deepEqual([code, out.status, Boolean(out.proportion_stop)], [4, 'round_limit', true]);
  const { file } = homeInbox(r.project, loadConfig(r.project).config);
  assert.deepEqual(lessons(file).filter((each) => each.key === 'review-rounds'), []);
});

test('a first file renamed by a fix stays a first file: its finding is fixed, never filed', async (t) => {
  // process-proof: git's rename detection between the first reviewed head and the pushed one.
  const r = stopRepo(t);
  const seen = scripted(found(finding), found({ ...outside(), file: 'src/main.js' }));
  await r.step({ exec: seen.exec });
  // Close enough to its first text for git to call it a rename, grown past half of the change, and no other new file,
  // so only the rename can keep it a first file.
  // process-proof: git itself records the move, so its rename detection sees the file it moved.
  r.git('mv', 'src/app.js', 'src/main.js');
  r.write('src/main.js', `${src(2)}${'//\n'.repeat(45)}`);
  r.commit();
  const second = await r.step({ exec: seen.exec });
  assert.equal(second.status, 'fix_required', JSON.stringify(second.proportion));
  assert.deepEqual(second.proportion.stop.overflow, []);
});

test('a first head that was part of the change splits nothing: the rest pushed later is never overflow', async (t) => {
  // process-proof: round 1 reviews one file, and the push brings in more new files than the change first held.
  const r = stopRepo(t);
  const seen = scripted(found(finding), found(outside({ file: 'src/b.js' })));
  await r.step({ exec: seen.exec });
  r.write('src/app.js', grown());
  for (const name of ['b', 'c']) r.write(`src/${name}.js`, `export const ${name} = 1;\n// log\n// log\n`);
  r.commit();
  const second = await r.step({ exec: seen.exec });
  assert.equal(second.status, 'fix_required', JSON.stringify(second.proportion));
  assert.deepEqual(second.proportion.stop.overflow, []);
});

test('overflowBase: every first file, ignored ones too, both paths of a rename, and none for a partial first head', (t) => {
  assert.deepEqual(overflowBase({ firstAll: ['a', 'gen/x'], nowAll: ['a', 'gen/x', 'o'], moved: [] }), ['a', 'gen/x']);
  assert.deepEqual(overflowBase({ firstAll: ['a'], nowAll: ['b'], moved: [['a', 'b']] }), ['a', 'b']);
  assert.equal(overflowBase({ firstAll: ['a'], nowAll: ['a', 'b', 'c'], moved: [] }), null, 'more new files than first ones');
  for (const missing of [{ firstAll: null }, { nowAll: null }, { moved: null }, { firstAll: [] }]) {
    assert.equal(overflowBase({ firstAll: ['a'], nowAll: ['a'], moved: [], ...missing }), null, JSON.stringify(missing));
  }
  // process-proof: the history reads the first change's files from git, a file review.ignore lists among them.
  const r = stopRepo(t, { change: (write) => (write('src/app.js', src(2)), write('src/gen/x.js', '1\n')) });
  // process-proof: the first reviewed head is the change's commit, which only git names.
  const first = r.git('rev-parse', 'HEAD');
  // process-proof: the base tip the history diffs against is the main branch's commit.
  const tip = r.git('rev-parse', 'main');
  const read = buildHistory({ root: r.dir, rounds: [{ round: 1, head: first }], baseTip: tip, head: first, review: { ignore: ['src/gen/**'], nonBehaviour: [] } });
  assert.deepEqual([read.originalFiles, read.firstAll.sort()], [['src/app.js'], ['src/app.js', 'src/gen/x.js']]);
});

test('more overflow than the cause lists keeps the fix route, since the round cap floor could not file it', async (t) => {
  const r = stopRepo(t);
  const many = [...Array(51).keys()].map((i) => outside({ line: 1 + (i % 3), title: `the other module logs too much, case ${i}` }));
  const { second } = await twoRounds(r, many);
  assert.equal(second.status, 'fix_required', JSON.stringify(second.proportion_stop ?? null));
  assert.deepEqual(second.proportion.stop.overflow, []);
  assert.ok(second.proportion.stop.fix.length > 0);
  assert.match(second.proportion.stop.unfiled, /^the record does not /u);
});

test('a later stage that blocks on a finding and a flow rebuilds the split, so its finding is fixed', async () => {
  const f = (id, file) => ({ id, file, line: 1, title: id, severity: 'medium', state: 'open' });
  const entry = (finding) => ({ pass: `p-${finding.id}`, reviewer: 'codex', open: 1, findings: [finding] });
  const at = (round, fix) => ({ round, head: `h${round}`, open: 1, findings: [{ title: 'x', file: 'src/app.js', line: 1 }], fix });
  const s = {
    head: 'h2', map: {}, consent: () => true,
    state: { rounds: [{ head: 'h1' }, { head: 'h2' }], passes: {}, index: {} },
    planHistory: () => ({ rounds: [at(1, { added: 30, code_added: 30, removed: 0, files: ['src/app.js'] }), at(2, null)], originalFiles: ['src/app.js'], originalCodeAdded: 40, firstAll: ['src/app.js'], nowAll: ['src/app.js', 'src/other.js'], moved: [] }),
  };
  assert.equal(await proportionStop(s, { open: [entry(f('R2-1', 'src/other.js'))] }), true, 'the first stage is all overflow');
  assert.equal(await proportionStop(s, { open: [entry(f('R2-2', 'src/app.js'))], flows: [{ flow: 'booking' }] }), false);
  assert.deepEqual(s.proportionSplit, { overflow: ['R2-1'], fix: ['R2-2'], unnamed: 0 });
  assert.equal(await proportionStop({ ...s, overflow: null }, { open: [entry(f('R2-3', 'src/other.js'))] }, { advance: false }), false, 'a stage the Human took over is never passed on');
});

test('a stage the Human took over from an out-of-quota reviewer is never passed on, whatever its open findings', async (t) => {
  // process-proof: two reviewers in one stage over two pushed heads, the second out of quota on the second head.
  const planner = "let s='';process.stdin.on('data',c=>s+=c).on('end',()=>console.log(JSON.stringify({depth:'single',stages:[{name:'independent',passes:[{id:'extra:lint',reviewer:'lint',kind:'exec',files:null}]}]})))";
  const config = { ...baseConfig, review: { planCommand: 'node scripts/plan.mjs', reviewers: { lint: { kind: 'exec', command: ['node', 'scripts/lint.mjs'], stage: 'independent' } } } };
  const r = stopRepo(t, { config, baseFiles: { 'scripts/plan.mjs': planner, 'scripts/lint.mjs': '\n' } });
  let round = 1;
  const exec = async (reviewer) => {
    if (reviewer.name === 'codex-local') return round === 1 ? found(finding) : found(outside());
    return round === 1 ? found() : { status: 'quota', reason: 'You hit your usage limit' };
  };
  assert.equal((await r.step({ exec })).status, 'fix_required');
  round = 2;
  r.write('src/app.js', grown());
  r.write('src/other.js', 'export const other = 1;\n// log\n// log\n');
  r.commit();
  assert.equal((await r.step({ exec })).status, 'blocked_quota');
  const taken = await r.step({ exec }, { quotaFallback: 'human' });
  assert.equal(taken.status, 'fix_required', JSON.stringify({ stage: taken.stage, stop: taken.proportion_stop }));
  assert.equal(taken.proportion.stop.overflow.length, 1, 'the split is still named');
});
