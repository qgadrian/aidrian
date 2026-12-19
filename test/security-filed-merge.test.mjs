import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

// Full autonomy's security stand-in (lib/review/residual-filed.mjs, its SECURITY kind) at merge: the gate and the merge
// guard let a security finding through only while its own entry stands, read again with its citation, its labels, and
// its flows; a head that holds residuals too needs both; and at the cap, the cap's own filing then takes the rest.

import { loadConfig } from '../plugins/aidrian/lib/config.mjs';
import { guardResidual } from '../plugins/aidrian/lib/review/residual-filed.mjs';
import { guardFiled, runFileFindings, substitutedRow } from '../plugins/aidrian/lib/review/round-cap-filed.mjs';
import { readLocalState } from '../plugins/aidrian/lib/review/state.mjs';
import { card, HEAD, repo, trailOf } from './merge-trust-fixture.mjs';
import { runFixture } from './project-start-fixture.mjs';
import { COMMENT as RESIDUAL_COMMENT, ENV, FILES, received, standIn, tableAccepted, writerForge } from './residual-filed-fixture.mjs';
import { attendedGate, capped, CONFIRMS, finding, optIn, passedTrail, team, URL } from './round-cap-filed-fixture.mjs';
import { answerHead, bodyMarked, commentOf, ISSUE, lateLow, secure } from './security-filed-fixture.mjs';

const issues = (issue) => (name, n) => (name === 'acme/notes' && n === 9 ? issue : null);
const gate = (t, r, project, { trail = passedTrail(r, [card(), commentOf()]), issue = ISSUE, over = {} } = {}) => {
  const { code, result } = attendedGate(t, project, { text: r.text, trail, over: { issue: issues(issue), ...over } });
  return { code, why: result.why, route: result.route?.command ?? result.route, substitutes: result.substitutes?.map((each) => each.kind) };
};
const forgeOf = (trail, issue = ISSUE) => () => ({ change: () => ({ number: 7, headRefOid: HEAD, baseRefName: 'main', url: URL }), reviewTrail: () => trail, issue: issues(issue) });
const guard = (r, project, trail, over = {}) => {
  const at = Date.now();
  return guardResidual({ project, state: readLocalState(r.project, 7), pr: 7, head: HEAD, forge: forgeOf(trail), startedAt: at, now: () => at, ...over });
};
const ROUTE = 'aidrian pr file-residuals 7 --security --brief';

test('a late low marked security, or a body acceptance marked since, merges only while its entry stands, read again', async (t) => {
  let files = FILES;
  answerHead(t, () => files);
  for (const held of [lateLow(), bodyMarked()]) {
    const name = held.accepted_by;
    const r = repo(t, team());
    r.record(received([held]));
    const on = optIn(r, true);
    const before = gate(t, r, on, { trail: passedTrail(r, [card()]) });
    assert.deepEqual([before.code, before.route], [1, ROUTE], name);
    assert.equal(gate(t, r, on, { trail: trailOf(r.text, { comments: [] }) }).route, 'aidrian pr await-review 7 --request', `${name}: the bot's pass is pending`);
    assert.match(guard(r, on, passedTrail(r)).why, /R2-1, which only the Human lets merge, and no security stand-in stands for head abcdef1: none is recorded .*`aidrian pr file-residuals --security`/u, name);
    await secure(t, r, on, passedTrail(r, [card()]));
    const trail = passedTrail(r, [card(), commentOf()]);
    const passed = gate(t, r, on, { trail });
    assert.deepEqual([passed.code, passed.substitutes], [0, ['security-filed']], `${name}: ${passed.why}`);
    assert.deepEqual(guard(r, on, trail), { allow: true }, name);
    if (held.accepted_by !== 'late-round') continue;
    const unlabelled = { ...ISSUE, labels: ISSUE.labels.filter((each) => each !== 'security') };
    assert.match(gate(t, r, on, { issue: unlabelled }).why, /the security findings filed for it cannot stand in for the Human: issue acme\/notes#9 does not carry the security label/u);
    assert.match(guard(r, on, trail, { forge: forgeOf(trail, unlabelled) }).why, /does not carry the security label/u);
    files = { ...FILES, 'src/a.js': 'export const a = 2;\n' };
    assert.match(gate(t, r, on).why, /the citation for finding R2-1 does not check/u, 'the citation is read again');
    files = FILES;
    // A security flow the team adds after the judge ruled.
    const flows = { 'data-security': { files: ['src/**'], invariants: [{ id: 'd1', text: 'x' }] } };
    const flowed = trailOf(JSON.stringify(team({ review: { record: 'local', flows } })), { comments: [card(), commentOf()] });
    assert.match(gate(t, r, on, { trail: flowed }).why, /finding R2-1 is in a file of security flow data-security/u);
    assert.match(guard(r, on, flowed).why, /finding R2-1 is in a file of security flow data-security/u);
    assert.match(gate(t, r, optIn(r, false)).why, /full autonomy is off/u);
  }
});

test('a head that holds a residual and a security finding merges only once both entries stand, the security one routed first', async (t) => {
  answerHead(t);
  const r = repo(t, team());
  r.record(received([tableAccepted('R2-5'), lateLow()]));
  const on = optIn(r, true);
  const issue = { ...ISSUE, body: 'From #7: R2-1, R2-5.' };
  const alone = passedTrail(r, [card(), commentOf()]);
  assert.equal(gate(t, r, on, { issue }).route, ROUTE);
  await secure(t, r, on, passedTrail(r, [card()]), { issue });
  const half = gate(t, r, on, { issue, trail: alone });
  assert.deepEqual([half.code, half.route], [1, 'aidrian pr file-residuals 7 --brief'], half.why);
  assert.match(guard(r, on, alone, { forge: forgeOf(alone, issue) }).why, /no residual stand-in stands/u);
  const { filed } = await standIn(t, r, on, passedTrail(r, [card()]), { issue, commentId: 102 });
  const both = passedTrail(r, [card(), commentOf(), { ...RESIDUAL_COMMENT, id: 102, body: filed.writes.comments[0] }]);
  const passed = gate(t, r, on, { issue, trail: both });
  assert.deepEqual([passed.code, passed.substitutes], [0, ['security-filed', 'residual-filed']], passed.why);
  assert.deepEqual(guard(r, on, both, { forge: forgeOf(both, issue) }), { allow: true });
});

test('a project run`s merge writes one row for each kind, and each kind has a budget of 3 merges', async (t) => {
  answerHead(t);
  const fx = runFixture(t);
  const r = repo(t, team());
  r.record(received([lateLow()]));
  const on = optIn(r, true);
  await secure(t, r, on, passedTrail(r, [card()]));
  const take = (pr) => {
    const state = readLocalState(r.project, 7);
    const at = Date.now();
    const trail = passedTrail(r, [card(), commentOf()]);
    const held = guardResidual({ project: on, state, pr: 7, head: HEAD, forge: forgeOf(trail), startedAt: at, now: () => at, memo: { run: 'launch', home: fx.project } });
    assert.equal(held.allow, true, `${pr}: ${held.why}`);
    return held.take();
  };
  assert.equal(take(7), null);
  const rows = () => fx.rows().filter((row) => row.event === 'substituted').map(({ kind, pr, findings }) => [kind, pr, findings]);
  assert.deepEqual(rows(), [['security-filed', 7, ['R2-1']]]);
  const substitute = { kind: 'security-filed', issue: 'acme/notes#9', findings: ['R2-1'] };
  // Three other pull requests spend the budget, and #7 then has none left.
  for (const pr of [1, 2, 3]) assert.equal(substitutedRow({ home: fx.project, run: 'launch', pr, head: HEAD, substitute }), null);
  assert.match(take(7), /merged 3 pull requests on a security-filed stand-in already, its most \(3\)/u);
});

test('at the round cap, the security stand-in comes first, and the cap`s filing then takes every open finding', async (t) => {
  answerHead(t);
  const r = repo(t, team());
  const over = { body: 'What it breaks.' };
  r.record(capped([finding('R2-1', 'medium', { security: true, ...over }), finding('R2-2', 'low')]));
  const on = optIn(r, true);
  const issue = { ...ISSUE, body: 'From #7: R2-1, R2-2.' };
  const before = gate(t, r, on, { issue, trail: passedTrail(r, [card()]) });
  assert.deepEqual([before.code, before.route], [1, ROUTE], before.why);
  await secure(t, r, on, passedTrail(r, [card()]), { issue });
  const trail = passedTrail(r, [card(), commentOf()]);
  assert.equal(gate(t, r, on, { issue, trail }).route, `aidrian pr file-findings 7 --issue <issue> --head ${HEAD}`);
  // The cap's writer, whose issue shows no more of the security finding than the security one may.
  const file = async (given, visibility = 'PUBLIC') => {
    const { forge, writes } = writerForge(trail, { issue: given, commentId: 103 });
    t.mock.method(console, 'log', () => {});
    try {
      await runFileFindings(['7', '--issue', '9'], on, loadConfig(on).config, { forge: { ...forge, visibility: () => visibility }, repo: 'acme/notes', prefix: '', env: ENV, host: CONFIRMS });
    } finally {
      t.mock.restoreAll();
    }
    return writes;
  };
  await assert.rejects(file({ ...issue, body: `${issue.body} issueR21` }), /shows the title, description, or file of finding R2-1/u);
  const writes = await file(issue);
  const filed = passedTrail(r, [card(), commentOf(), { ...commentOf(), id: 103, body: writes.comments[0] }]);
  const passed = gate(t, r, on, { issue, trail: filed });
  assert.deepEqual([passed.code, passed.substitutes], [0, ['security-filed', 'round-cap-filed']], passed.why);
  const at = Date.now();
  const merge = (state) => guardFiled({ project: on, state, pr: 7, head: HEAD, named: true, forge: forgeOf(filed, issue), startedAt: at, now: () => at });
  assert.deepEqual(merge(readLocalState(r.project, 7)), { allow: true, route: '' });
  const alone = readLocalState(r.project, 7);
  alone.substitutes = alone.substitutes.filter((each) => each.kind !== 'security-filed');
  assert.match(merge(alone).route, /finding R2-1 is marked security/u, 'the cap`s entry alone covers no security finding');
});

test('the skills file a security finding by the route`s own judge and command, and write only ids where the issue is public', () => {
  const flat = (file) => readFileSync(path.join(import.meta.dirname, '../plugins/aidrian/skills', file), 'utf8').replace(/\s+/gu, ' ');
  const plan = flat('pr-review-loop/references/review-plan.md');
  const section = plan.slice(plan.indexOf('## Full autonomy files the residuals'), plan.indexOf('## At the cap: a judge\'s waiver'));
  assert.match(section, /`--security`.*`security-engineer`/u);
  assert.match(section, /only the pull request and the ids/u);
  assert.match(section, /ask the gate again|Then ask `aidrian pr auto-merge <n> --check --json` again/u);
});
