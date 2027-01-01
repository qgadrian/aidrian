import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

// Full autonomy's residual stand-in (lib/review/residual-filed.mjs), read at merge: `aidrian pr auto-merge --check` and
// the merge guard let a table acceptance above low through only while the residuals filed and judged for the head
// stand, read again; at the round cap, the cap's own stand-in may then file the rest. residual-filed.test.mjs tests the
// writer.

import { fileableAtCap, guardFiled, ROUND_CAP_FILED } from '../plugins/aidrian/lib/review/round-cap-filed.mjs';
import { guardResidual, RESIDUAL_FILED, residualComment } from '../plugins/aidrian/lib/review/residual-filed.mjs';
import { emptyState, readLocalState } from '../plugins/aidrian/lib/review/state.mjs';
import { card, CHECKS, HEAD, repo, TEAM, trailOf } from './merge-trust-fixture.mjs';
import { COMMENT, IDS, ISSUE, received, standIn, tableAccepted } from './residual-filed-fixture.mjs';
import { attendedGate, BOT, capped, COMMENT as CAP_COMMENT, ENTRY, IDS as CAP_IDS, OPEN, optIn, passedTrail, team, URL } from './round-cap-filed-fixture.mjs';

// The gate in a session a Human attends, with the review trail's `comments` and issue #9 as `issue`.
const gate = (t, project, r, { comments = [card(), COMMENT], issue = ISSUE } = {}) =>
  attendedGate(t, project, { text: r.text, trail: passedTrail(r, comments), over: { issue: (name, n) => (name === 'acme/notes' && n === 9 ? issue : null) } });

test('the gate lets a table acceptance above low through once the residuals filed and judged for the head stand, and only then', async (t) => {
  const r = repo(t, team());
  r.record(received());
  const on = optIn(r, true);
  const before = gate(t, on, r);
  assert.equal(before.code, 1);
  assert.match(before.result.why, /the disposition table accepted finding R2-1 as a residual on its reviewer's axes, above low severity, so the merge waits for the Human/u);
  // No stand-in recorded: the refusal names the route to one, which a run reads, under full autonomy and, with it off,
  // under the team's github.autoMerge.allow, the consent the gate itself read (lesson 036115f1).
  assert.ok(before.result.why.includes('run `aidrian pr file-residuals 7 --brief` as its own command'), before.result.why);
  const off = gate(t, optIn(r, false), r);
  assert.deepEqual(off.result.route?.kind, 'file-residuals', `full autonomy off, auto-merge allowed: the route is offered (${off.result.why})`);
  r.record(received([tableAccepted('R2-1', 'high')]));
  assert.ok(!gate(t, optIn(r, true), r).result.why.includes('file-residuals'), 'a high residual: no route');
  r.record(received());
  await standIn(t, r, on, passedTrail(r, [card()]));
  const passed = gate(t, on, r);
  assert.equal(passed.code, 0, passed.result.why);
  assert.deepEqual(passed.result.substitutes, [{ kind: RESIDUAL_FILED, head: HEAD, issue: 'acme/notes#9', findings: IDS }]);
  for (const [name, over, pattern] of [
    ['a closed issue', { issue: { ...ISSUE, state: 'closed' } }, /issue acme\/notes#9 is closed/u],
    ['an issue without the label', { issue: { ...ISSUE, labels: [] } }, /does not carry the aidrian-substitute label/u],
    ['no comment on the pull request', { comments: [card()] }, /the comment that names the stand-in is not on the pull request/u],
    ['no pass of the review bot', { comments: [COMMENT] }, /never stands in for the review bot/u],
  ]) {
    const result = gate(t, on, r, over);
    assert.deepEqual([result.code, result.result.reason, result.result.substitutes], [1, 'review', undefined], name);
    assert.match(result.result.why, /and the residuals filed for it cannot stand in for the Human: /u, name);
    assert.match(result.result.why, pattern, name);
  }
  // A comment posted before this release named full autonomy: an entry recorded then still stands on it, and no other text.
  const legacy = { ...COMMENT, body: residualComment({ head: HEAD, issue: 'acme/notes#9', url: ISSUE.url, ids: IDS, legacy: true }) };
  assert.match(legacy.body, /Under full autonomy, a fresh product-manager judge/u);
  assert.equal(gate(t, on, r, { comments: [card(), legacy] }).code, 0, 'the earlier text stands');
  assert.match(gate(t, on, r, { comments: [card(), { ...COMMENT, body: legacy.body.replace('Under full autonomy, a', 'Under some rule, a') }] }).result.why, /no longer says what was filed/u);
  // Full autonomy off on this machine: the team's auto-merge consent still backs the entry, which stands.
  const unautonomous = gate(t, optIn(r, false), r);
  assert.equal(unautonomous.code, 0, unautonomous.result.why);
  assert.deepEqual(unautonomous.result.substitutes, [{ kind: RESIDUAL_FILED, head: HEAD, issue: 'acme/notes#9', findings: IDS }]);
  // With the team's auto-merge off too, the merge guard finds no consent, and the entry stands for nothing.
  const unmerged = trailOf(JSON.stringify(team({ github: { ...CHECKS, autoMerge: { ...TEAM, allow: false }, reviewer: BOT } })), { comments: [card(), COMMENT] });
  const at = Date.now();
  const denied = guardResidual({ project: optIn(r, false), state: readLocalState(r.project, 7), pr: 7, head: HEAD, startedAt: at, now: () => at,
    forge: () => ({ change: () => ({ number: 7, headRefOid: HEAD, baseRefName: 'main', url: URL }), reviewTrail: () => unmerged, issue: (name, n) => (name === 'acme/notes' && n === 9 ? ISSUE : null), visibility: () => 'PRIVATE' }) });
  assert.equal(denied.allow, false);
  assert.match(denied.why, /full autonomy is off \(.*\), and the team does not allow auto-merge \(github\.autoMerge\.allow on main\)/u);
  optIn(r, true);
  // The verdict the entry holds edited after it was recorded: it is no longer the judge's own report.
  const edited = readLocalState(r.project, 7);
  edited.substitutes[0].verdict = edited.substitutes[0].verdict.replace('no decision says otherwise', 'edited');
  r.record((state) => Object.assign(state, edited));
  assert.match(gate(t, on, r).result.why, /the verdict given is not the final report the judge returned/u);
});

test('a residual the record gains after the stand-in, or a new head, voids it', async (t) => {
  const r = repo(t, team());
  r.record(received());
  const on = optIn(r, true);
  await standIn(t, r, on, passedTrail(r, [card()]));
  const entry = readLocalState(r.project, 7).substitutes[0];
  r.record(received([tableAccepted('R2-1'), tableAccepted('R2-2')], { entry }));
  assert.match(gate(t, on, r).result.why, /the residuals or the record changed since the stand-in was recorded/u);
  r.record(received(undefined, { entry: { ...entry, head: '1234567890abcdef1234567890abcdef12345678' } }));
  assert.match(gate(t, on, r).result.why, /the disposition table accepted finding R2-1 as a residual/u, 'an entry of another head stands for nothing');
});

test('at the round cap, the cap`s stand-in files the rest once the residual stand-in covers the table acceptances', async (t) => {
  const r = repo(t, team());
  // The cap's open findings, and a medium the table accepted on its pass.
  const withResidual = (entry = null) => (state) => {
    capped(OPEN, entry ? { entry } : {})(state);
    state.passes = { 'agent:code-reviewer': { head: HEAD, list: [tableAccepted('R2-5')] } };
  };
  r.record(withResidual());
  const unit = emptyState(7, 'acme/notes');
  withResidual()(unit);
  assert.match(fileableAtCap(unit, HEAD).why, /the review step accepted a finding that only the Human lets merge/u);
  assert.deepEqual(fileableAtCap(unit, HEAD, { covered: new Set(['R2-5']) }), { ok: true, ids: CAP_IDS });
  // With full autonomy off, the team's auto-merge consent could file R2-5, but the cap's open findings would still wait
  // for the Human, since only full autonomy files them: the gate names no route to a judge (review round 1).
  const unautonomous = gate(t, optIn(r, false), r, { comments: [card()] });
  assert.equal(unautonomous.code, 1);
  assert.ok(!('route' in unautonomous.result), `no route: ${JSON.stringify(unautonomous.result.route)} ${unautonomous.result.why}`);
  assert.doesNotMatch(unautonomous.result.why, /file-residuals/u);
  const on = optIn(r, true);
  const issue = { ...ISSUE, body: 'Filed from #7: R2-1, R2-2, R2-5.' };
  const { filed } = await standIn(t, r, on, passedTrail(r, [card()]), { commentId: 102, issue });
  assert.equal(filed.code, 0);
  const residual = readLocalState(r.project, 7).substitutes[0];
  r.record((state) => {
    withResidual(ENTRY)(state);
    state.substitutes = [residual, ENTRY];
  });
  const comments = [card(), CAP_COMMENT, { ...COMMENT, id: 102, body: filed.writes.comments[0] }];
  const passed = gate(t, on, r, { comments, issue });
  assert.equal(passed.code, 0, passed.result.why);
  assert.deepEqual(passed.result.substitutes.map((each) => each.kind), [RESIDUAL_FILED, ROUND_CAP_FILED]);
  // The merge guard at the cap takes both for a merge that names the head.
  const forge = () => ({
    change: () => ({ number: 7, headRefOid: HEAD, baseRefName: 'main', url: URL }),
    reviewTrail: () => passedTrail(r, comments),
    issue: (name, n) => (name === 'acme/notes' && n === 9 ? issue : null),
  });
  const at = Date.now();
  assert.deepEqual(guardFiled({ project: on, state: readLocalState(r.project, 7), pr: 7, head: HEAD, named: true, forge, startedAt: at, now: () => at }), { allow: true, route: '' });
  // Without the residual stand-in, the cap's stand-in cannot stand.
  const alone = readLocalState(r.project, 7);
  alone.substitutes = [ENTRY];
  assert.match(guardFiled({ project: on, state: alone, pr: 7, head: HEAD, named: true, forge, startedAt: at, now: () => at }).route, /the review step accepted a finding that only the Human lets merge/u);
});
