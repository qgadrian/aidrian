import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

// Full autonomy's security stand-in (lib/review/residual-filed.mjs, its SECURITY kind) at merge: the gate and the merge
// guard let a security finding through only while its own entry stands, read again with its citation, its labels, its
// flows, and its issue's text against the repository's visibility; a head that holds residuals too needs both; and at the cap, the cap's own filing then takes the rest.

import { loadConfig } from '../plugins/aidrian/lib/config.mjs';
import { guardResidual } from '../plugins/aidrian/lib/review/residual-filed.mjs';
import { guardFiled, runFileFindings, substitutedRow } from '../plugins/aidrian/lib/review/round-cap-filed.mjs';
import { readLocalState } from '../plugins/aidrian/lib/review/state.mjs';
import { card, CHECKS, HEAD, repo, TEAM, trailOf } from './merge-trust-fixture.mjs';
import { runFixture } from './project-start-fixture.mjs';
import { COMMENT as RESIDUAL_COMMENT, ENV, FILES, received, standIn, tableAccepted, writerForge } from './residual-filed-fixture.mjs';
import { attendedGate, BOT, capped, CONFIRMS, finding, ISSUE_URL, optIn, passedTrail, team, URL } from './round-cap-filed-fixture.mjs';
import { answerHead, bodyMarked, commentOf, fixedText, ISSUE, lateLow, secure } from './security-filed-fixture.mjs';

const issues = (...given) => (name, n) => (name === 'acme/notes' && given.find((issue) => issue.number === n)) || null;
const gate = (t, r, project, { trail = passedTrail(r, [card(), commentOf()]), issue = ISSUE, over = {} } = {}) => {
  const { code, result } = attendedGate(t, project, { text: r.text, trail, over: { issue: issues(issue), visibility: () => 'PRIVATE', ...over } });
  return { code, why: result.why, route: result.route?.command ?? result.route, substitutes: result.substitutes?.map((each) => each.kind) };
};
const forgeOf = (trail, issue = ISSUE, over = {}) => () => ({ change: () => ({ number: 7, headRefOid: HEAD, baseRefName: 'main', url: URL }), reviewTrail: () => trail, issue: issues(issue), visibility: () => 'PRIVATE', ...over });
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
    // A security finding no security engineer ruled on holds the merge under the team's auto-merge consent alone too.
    const unruled = gate(t, r, optIn(r, false), { trail: passedTrail(r, [card()]) });
    assert.deepEqual([unruled.code, unruled.route], [1, ROUTE], `${name}: ${unruled.why}`);
    assert.match(guard(r, optIn(r, false), passedTrail(r)).why, /no security stand-in stands for head abcdef1: none is recorded/u, name);
    optIn(r, true);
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
    // Full autonomy off: the team's auto-merge consent backs the entry still; with that off too, nothing does.
    const unautonomous = gate(t, r, optIn(r, false));
    assert.deepEqual([unautonomous.code, unautonomous.substitutes], [0, ['security-filed']], `${name}: ${unautonomous.why}`);
    const unmerged = trailOf(JSON.stringify(team({ github: { ...CHECKS, autoMerge: { ...TEAM, allow: false }, reviewer: BOT } })), { comments: [card(), commentOf()] });
    assert.match(guard(r, optIn(r, false), unmerged).why, /full autonomy is off \(.*\), and the team does not allow auto-merge/u, name);
    optIn(r, true);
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

test('an issue edited after filing, or a repository made public since, voids the security entry at the gate and the merge guard', async (t) => {
  answerHead(t);
  const r = repo(t, team());
  r.record(received([lateLow()]));
  const on = optIn(r, true);
  const trail = passedTrail(r, [card(), commentOf()]);
  const fixed = { ...ISSUE, ...fixedText() };
  const asked = [];
  let judged = 0;
  const judge = (issue, visibility) => {
    judged += 1;
    const over = { visibility };
    const held = guard(r, on, trail, { forge: (options) => ({ ...forgeOf(trail, issue, over)(), visibility: () => {
      asked.push(options);
      return visibility();
    } }) });
    const { code, why } = gate(t, r, on, { issue, trail, over });
    assert.equal(code === 0, held.allow, 'the gate and the guard agree');
    return held.allow ? null : [why, held.why];
  };
  const unread = () => {
    throw new Error('HTTP 502');
  };
  await secure(t, r, on, passedTrail(r, [card()]), { issue: fixed, over: { visibility: () => 'PUBLIC' } });
  assert.equal(judge(fixed, () => 'PUBLIC'), null);
  assert.equal(judge(fixed, unread), null, 'nothing to show, whatever the visibility');
  for (const edited of [{ body: `${fixed.body}\nWhoever guesses an id reads another tenant.` }, { title: 'Tenant leak of #7' }, { title: 'Tenant leak', body: 'Names neither the pull request nor an id.' }]) {
    for (const why of judge({ ...fixed, ...edited }, () => 'PUBLIC')) assert.match(why, /issue acme\/notes#9 files a security finding on a repository that is not private, and holds other text than it may/u);
  }
  // Free text, filed while the repository was private.
  assert.equal(judge(ISSUE, () => 'PRIVATE'), null);
  for (const why of judge(ISSUE, () => 'PUBLIC')) assert.match(why, /on a repository that is not private/u);
  for (const why of judge(ISSUE, unread)) assert.match(why, /whether the repository is private could not be read/u);
  assert.ok(asked.length === judged && asked.every((options) => options.timeoutMs > 0 && options.killSignal === 'SIGKILL'), 'the guard reads it once a merge, in the time left');
});

test('at the round cap, the security stand-in comes first, and the cap`s filing then takes every open finding, by its id alone on a public repository', async (t) => {
  answerHead(t);
  const r = repo(t, team());
  r.record(capped([finding('R2-1', 'medium', { security: true, body: 'What it breaks.' }), finding('R2-2', 'low')]));
  const on = optIn(r, true);
  let visibility = 'PUBLIC';
  const over = { visibility: () => visibility };
  const judged = { ...ISSUE, ...fixedText() };
  const text = fixedText(['R2-1', 'R2-2']);
  const issue = { ...ISSUE, number: 10, url: ISSUE_URL.replace(/9$/u, '10'), ...text };
  const ask = (trail, capIssue = issue) => attendedGate(t, on, { text: r.text, trail, over: { ...over, issue: issues(judged, capIssue) } });
  const before = ask(passedTrail(r, [card()]));
  assert.deepEqual([before.code, before.result.route.command], [1, ROUTE], before.result.why);
  await secure(t, r, on, passedTrail(r, [card()]), { issue: judged, over });
  const trail = passedTrail(r, [card(), commentOf()]);
  const route = { kind: 'file-findings', command: `aidrian pr file-findings 7 --issue <issue> --head ${HEAD}` };
  const routed = ask(trail).result;
  assert.deepEqual(routed.route, { ...route, issue: text }, 'the session has the text before it files');
  const told = `with exactly the title ${JSON.stringify(text.title)} and the body ${JSON.stringify(text.body)}`;
  assert.ok(routed.why.includes(told), routed.why);
  visibility = 'PRIVATE';
  assert.deepEqual(gate(t, r, on, { issue: { ...ISSUE, body: 'From #7: R2-1.' }, trail }).route, route.command);
  visibility = 'PUBLIC';

  // The merge guard's denial gives the same text, with no entry and with a stale one.
  const merge = (given, capIssue = issue, state = readLocalState(r.project, 7)) => {
    const at = Date.now();
    return guardFiled({ project: on, state, pr: 7, head: HEAD, named: true, forge: forgeOf(given, null, { ...over, issue: issues(judged, capIssue) }), startedAt: at, now: () => at });
  };
  assert.ok(merge(trail).route.includes(told), merge(trail).route);

  const file = async (given) => {
    const { forge, writes } = writerForge(trail, { commentId: 103 });
    t.mock.method(console, 'log', () => {});
    try {
      await runFileFindings(['7', '--issue', '10'], on, loadConfig(on).config, { forge: { ...forge, ...over, issue: issues(judged, given) }, repo: 'acme/notes', prefix: '', env: ENV, host: CONFIRMS });
    } finally {
      t.mock.restoreAll();
    }
    return writes;
  };
  const telling = { ...issue, body: 'From #7: R2-1, R2-2. Whoever guesses an id reads another tenant.' };
  // One that names neither the pull request nor an id too: told to edit it, the session would leave the text in its history.
  const malformed = { ...issue, title: 'Tenant leak', body: 'Whoever guesses an id reads another tenant.' };
  for (const given of [telling, malformed]) {
    await assert.rejects(file(given), (error) => /issue acme\/notes#10 files a security finding on a repository that is not private/u.test(error.message) && error.message.includes(told));
  }
  const writes = await file(issue);
  const filed = passedTrail(r, [card(), commentOf(), { ...commentOf(), id: 103, body: writes.comments[0] }]);
  const passed = ask(filed);
  assert.deepEqual([passed.code, passed.result.substitutes?.map((each) => each.kind)], [0, ['security-filed', 'round-cap-filed']], passed.result.why);
  assert.deepEqual(merge(filed), { allow: true, route: '' });

  // Edited after filing: both refuse, and name the text of a new filing.
  for (const given of [telling, malformed]) {
    const edited = ask(filed, given).result;
    assert.match(edited.why, /issue acme\/notes#10 files a security finding on a repository that is not private/u);
    assert.deepEqual(edited.route, { ...route, issue: text });
  }
  const denied = merge(filed, telling);
  assert.match(denied.route, /issue acme\/notes#10 files a security finding on a repository that is not private.*one new open follow-up issue/u);
  // The same free text stands while the repository reads as private, and no longer once it does not.
  visibility = 'PRIVATE';
  assert.deepEqual(merge(filed, telling), { allow: true, route: '' });
  assert.equal(ask(filed, telling).code, 0);
  visibility = null;
  const unread = merge(filed, telling);
  assert.equal(unread.allow, false);
  assert.match(unread.route, /whether the repository is private could not be read/u);
  assert.doesNotMatch(unread.route, /new open follow-up issue/u, 'a read that fails is no stale filing');

  visibility = 'PUBLIC';
  const alone = readLocalState(r.project, 7);
  alone.substitutes = alone.substitutes.filter((each) => each.kind !== 'security-filed');
  assert.match(merge(filed, issue, alone).route, /finding R2-1 is marked security/u, 'the cap`s entry alone covers no security finding');
});

test('the skills file a security finding by the route`s own judge and command, and write only ids where the issue is public', () => {
  const flat = (file) => readFileSync(path.join(import.meta.dirname, '../plugins/aidrian/skills', file), 'utf8').replace(/\s+/gu, ' ');
  const plan = flat('pr-review-loop/references/review-plan.md');
  const section = plan.slice(plan.indexOf('## Full autonomy files the residuals'), plan.indexOf('## At the cap: a judge\'s waiver'));
  assert.match(section, /`--security`.*`security-engineer`/u);
  assert.match(section, /when `next` gives the issue's title and body, use exactly those/u);
  const cap = plan.slice(plan.indexOf('## At the cap: full autonomy files the findings'), plan.indexOf('## Full autonomy files the residuals'));
  assert.match(cap, /When `route` has an `issue`, use exactly its `title` and `body`/u);
  assert.match(section, /ask the gate again|Then ask `aidrian pr auto-merge <n> --check --json` again/u);
});
