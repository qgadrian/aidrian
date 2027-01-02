// What the proportion stop (plugins/aidrian/lib/review/proportion.mjs, docs/review.md#the-proportion-stop) counts as
// the files the pull request first changed, the consent it reads, and where it holds back: a stage the Human took over,
// a record the round cap floor could not file, a later stage beside a flow, and the round-limit lesson it never writes;
// and what a push after the stop opens.
// review-proportion-stop.test.mjs tests the stop itself. Temporary repositories come from the review-run fixture.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { loadConfig } from '../plugins/aidrian/lib/config.mjs';
import { homeInbox, lessons } from '../plugins/aidrian/lib/lesson-inbox.mjs';
import { buildHistory } from '../plugins/aidrian/lib/review/extension.mjs';
import { fileableAtCap } from '../plugins/aidrian/lib/review/round-cap-filed.mjs';
import { overflowBase } from '../plugins/aidrian/lib/review/proportion.mjs';
import { proportionStop, TAKEN_OVER } from '../plugins/aidrian/lib/review/run.mjs';
import { readLocalState } from '../plugins/aidrian/lib/review/state.mjs';
import { baseConfig, grown, inside, outside, src, stopRepo, twoRounds } from './review-proportion-fixture.mjs';
import { finding, found, scripted } from './review-run-fixture.mjs';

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

test('overflowBase: every first file, ignored ones too, a whole-file rename, and none once a fix removed a first file\'s line', (t) => {
  const base = (files) => overflowBase({ stopFiles: () => files });
  const same = (file, removed = 0, deleted = false) => ({ from: file, to: file, removed, deleted });
  assert.deepEqual(base({ firstAll: ['a', 'gen/x'], nowAll: ['a', 'gen/x', 'o'], fixed: [same('a'), same('o')] }), ['a', 'gen/x']);
  assert.deepEqual(base({ firstAll: ['a'], nowAll: ['b'], fixed: [{ from: 'a', to: 'b', removed: 0, deleted: false }] }), ['a', 'b']);
  assert.deepEqual(base({ firstAll: ['a'], nowAll: ['a', 'o'], fixed: [same('o', 4)] }), ['a'], 'a line removed from a file the fixes brought in');
  assert.equal(base({ firstAll: ['a'], nowAll: ['a', 'b', 'c'], fixed: [] }), null, 'more new files than first ones');
  assert.equal(base({ firstAll: ['a'], nowAll: ['a', 'o'], fixed: [same('a', 1), same('o')] }), null, 'a fix removed a line from a first file');
  assert.equal(base({ firstAll: ['a'], nowAll: ['b'], fixed: [{ from: 'a', to: 'b', removed: 2, deleted: false }] }), null, 'a rename that lost lines');
  assert.equal(base({ firstAll: ['a'], nowAll: ['a'], fixed: [same('a', null)] }), null, 'a binary first file');
  assert.equal(base({ firstAll: ['a'], nowAll: [], fixed: [same('a', 0, true)] }), null, 'an empty first file deleted');
  assert.equal(base({ firstAll: ['a'], nowAll: ['a'], fixed: [{ from: 'a', to: 'a', removed: 0 }] }), null, 'a change whose deletion status is not known');
  assert.equal(base({ firstAll: ['a', 'b'], nowAll: ['b'], fixed: [{ from: 'a', to: 'b', removed: 0, deleted: false }] }), null, 'a first file renamed onto another');
  assert.equal(base({ firstAll: ['a'], nowAll: ['a'], fixed: [{ from: 'o', to: 'a', removed: 0, deleted: false }] }), null, 'a file renamed onto a first file');
  for (const missing of [{ firstAll: null }, { nowAll: null }, { fixed: null }, { firstAll: [] }, { fixed: [{ from: 'a' }] }]) {
    assert.equal(base({ firstAll: ['a'], nowAll: ['a'], fixed: [], ...missing }), null, JSON.stringify(missing));
  }
  assert.equal(overflowBase({ originalFiles: ['a'] }), null, 'a history that cannot read them');
  // process-proof: the history reads the first change's files from git, a file review.ignore lists among them.
  const r = stopRepo(t, { change: (write) => (write('src/app.js', src(2)), write('src/gen/x.js', '1\n')) });
  // process-proof: the first reviewed head is the change's commit, which only git names.
  const first = r.git('rev-parse', 'HEAD');
  // process-proof: the base tip the history diffs against is the main branch's commit.
  const tip = r.git('rev-parse', 'main');
  const read = buildHistory({ root: r.dir, rounds: [{ round: 1, head: first }], baseTip: tip, head: first, review: { ignore: ['src/gen/**'], nonBehaviour: [] } });
  assert.deepEqual([read.originalFiles, read.stopFiles().firstAll.sort()], [['src/app.js'], ['src/app.js', 'src/gen/x.js']]);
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
    head: 'h2', map: {}, consent: () => ({ on: true }),
    state: { rounds: [{ head: 'h1' }, { head: 'h2' }], passes: {}, index: {} },
    planHistory: () => ({ rounds: [at(1, { added: 30, code_added: 30, removed: 0, files: ['src/app.js'] }), at(2, null)], originalFiles: ['src/app.js'], originalCodeAdded: 40, stopFiles: () => ({ firstAll: ['src/app.js'], nowAll: ['src/app.js', 'src/other.js'], fixed: [] }) }),
  };
  assert.equal(await proportionStop(s, { open: [entry(f('R2-1', 'src/other.js'))] }), true, 'the first stage is all overflow');
  assert.equal(await proportionStop(s, { open: [entry(f('R2-2', 'src/app.js'))], flows: [{ flow: 'booking' }] }), false);
  assert.deepEqual(s.proportionSplit, { overflow: ['R2-1'], fix: ['R2-2'], unnamed: 0 });
  const taken = { ...s, overflow: null };
  assert.equal(await proportionStop(taken, { open: [entry(f('R2-3', 'src/other.js'))] }, { advance: false }), false, 'a stage the Human took over is never passed on');
  assert.deepEqual(taken.proportionSplit, { overflow: [], fix: ['R2-3'], unnamed: 0, unfiled: TAKEN_OVER }, 'and its overflow is fixed');
});

test('a stage the Human took over from an out-of-quota reviewer is never passed on, and its overflow is fixed', async (t) => {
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
  // No sign-off command is printed while a finding is open there, so the overflow is fixed, as before the stop.
  assert.deepEqual([taken.proportion.stop.overflow, taken.proportion.stop.fix.length, taken.proportion.stop.unfiled], [[], 1, TAKEN_OVER]);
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
