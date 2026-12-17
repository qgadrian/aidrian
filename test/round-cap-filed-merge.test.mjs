import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

// Full autonomy's stand-in at the round cap (lib/review/round-cap-filed.mjs), read at merge: `aidrian pr auto-merge
// --check` and the merge guard take the follow-up issue recorded for the capped head only while everything it rests on
// holds again on the forge. round-cap-filed.test.mjs tests its writer.

import { runAutoMerge } from '../plugins/aidrian/lib/pr-auto-merge.mjs';
import { ROUND_CAP_FILED } from '../plugins/aidrian/lib/review/round-cap-filed.mjs';
import { check as mergeCheck } from '../plugins/aidrian/lib/rules/github/merge-review.mjs';
import { card, CHECKS, cliForge, HEAD, OLD, repo, TEAM, trailOf } from './merge-trust-fixture.mjs';
import { capped, COMMENT, ENTRY, finding, IDS, ISSUE, OPEN, optIn, passedTrail, team, URL } from './round-cap-filed-fixture.mjs';

// The gate over the fixture's forge, with the follow-up issue and the trail given; `unattended` whether no Human attends.
function gate(t, project, r, { issue = ISSUE, trail = passedTrail(r), unattended = true, plain = false, text = r.text } = {}) {
  const out = [];
  t.mock.method(console, 'log', (line) => out.push(line));
  t.mock.method(console, 'error', () => {});
  const forge = { ...cliForge(text, { trail }).forge, issue: (name, n) => (name === 'acme/notes' && n === 9 ? issue : null) };
  const code = runAutoMerge(['7', plain ? '--check' : '--json'], project, { forge, unattended: () => unattended });
  t.mock.restoreAll();
  return { code, out, result: plain ? null : JSON.parse(out.join('\n')) };
}

test('the gate takes the recorded stand-in for the capped head under full autonomy, and names it; without full autonomy the cap waits as before', (t) => {
  const r = repo(t, team());
  // No stand-in recorded yet: under full autonomy the refusal names the route to it, which a run reads; off, it does not.
  r.record(capped());
  const route = `run \`aidrian pr file-findings 7 --issue <issue> --head ${HEAD}\` as its own command`;
  const on = optIn(r, true);
  const routed = gate(t, on, r);
  assert.equal(routed.code, 1);
  assert.ok(routed.result.why.includes(route), routed.result.why);
  assert.ok(!gate(t, optIn(r, false), r).result.why.includes('file-findings'), 'full autonomy off: no route');
  optIn(r, true);
  r.record(capped(OPEN, { entry: ENTRY }));
  const passed = gate(t, on, r);
  assert.equal(passed.code, 0, passed.result.why);
  assert.deepEqual(passed.result.substitutes, [{ kind: ROUND_CAP_FILED, head: HEAD, issue: 'acme/notes#9', findings: IDS }]);
  assert.equal(gate(t, on, r, { unattended: false }).code, 0, 'in a session a Human attends too');
  assert.match(gate(t, on, r, { plain: true }).out[0], /^auto-merge allowed for #7 at abcdef1 with round-cap-filed in place of the Human's answer at the round cap \(R2-1, R2-2 filed as acme\/notes#9\)/u);
  const refused = (result) => [result.code, result.result.reason, result.result.substitutes];
  // Full autonomy off on this machine: the review stays stopped at its cap, as before.
  const off = gate(t, optIn(r, false), r);
  assert.deepEqual(refused(off), [1, 'review', undefined]);
  assert.match(off.result.why, /is `round_limit`, and the follow-up issue recorded for it cannot stand in for the Human: full autonomy is off/u);
  for (const [name, over, pattern] of [
    ['a closed issue', { issue: { ...ISSUE, state: 'closed' } }, /issue acme\/notes#9 is closed/u],
    ['an issue that is a pull request', { issue: { ...ISSUE, change: true } }, /is a pull request, not an issue/u],
    ['an issue missing an id', { issue: { ...ISSUE, body: 'From #7: R2-2' } }, /does not list finding R2-1/u],
    ['an issue filed before the outcome', { issue: { ...ISSUE, created: '2026-11-18T08:00:00Z' } }, /was filed before the review stopped/u],
    ['an issue without the label', { issue: { ...ISSUE, labels: [] } }, /does not carry the aidrian-substitute label/u],
    ['no comment on the pull request', { trail: passedTrail(r, [card()]) }, /the comment that names the stand-in is not on the pull request/u],
    ['a comment by another account', { trail: passedTrail(r, [card(), { ...COMMENT, login: 'mallory' }]) }, /is not by the gh user/u],
    ['no pass of the review bot', { trail: passedTrail(r, [COMMENT]) }, /never stands in for the review bot/u],
  ]) {
    const result = gate(t, on, r, over);
    assert.deepEqual(refused(result), [1, 'review', undefined], name);
    assert.match(result.result.why, pattern, name);
  }
});

test('the gate refuses the stand-in for an open high or security finding, and in another repository, even with an entry written straight into the record', (t) => {
  const r = repo(t, team());
  const on = optIn(r, true);
  r.record(capped(OPEN, { entry: { ...ENTRY, issue: 'other/repo#9' } }));
  const result = gate(t, on, r);
  assert.match(result.result.why, /issue other\/repo#9 is not in the pull request's repository/u);
  for (const [name, findings, pattern] of [
    // A high finding is marked security on every write of the record (findings.mjs tieTwins).
    ['an open high', [...OPEN, finding('R2-3', 'high')], /finding R2-3 is marked security/u],
    ['a security-flagged medium', [finding('R2-1', 'medium', { security: true }), finding('R2-2', 'low')], /finding R2-1 is marked security/u],
  ]) {
    r.record(capped(findings, { entry: { ...ENTRY, findings: findings.map((each) => each.id) } }));
    const result = gate(t, on, r);
    assert.deepEqual([result.code, result.result.reason], [1, 'review'], name);
    assert.match(result.result.why, pattern, name);
  }
  // With no review bot set on the branches the forge holds, the stand-in never stands.
  r.record(capped(OPEN, { entry: ENTRY }));
  const unbotted = JSON.stringify(team({ github: { ...CHECKS, autoMerge: TEAM, reviewer: null } }));
  const held = gate(t, on, r, { text: unbotted, trail: trailOf(unbotted, { comments: [card(), COMMENT] }) });
  assert.equal(held.code, 1);
  assert.match(held.result.why, /no review bot is set/u);
});

// The merge guard in a session a Human attends, its forge reads through `forge` (the waiver's seam).
const guard = (r, command, forge) => {
  const at = Date.now();
  return mergeCheck(command, { cwd: r.dir, env: {}, input: {}, viewPr: () => ({ number: 7, headRefOid: HEAD, baseRefName: 'main', url: URL }), waiverForge: () => forge, startedAt: at, now: () => at });
};
const guardForge = (r, { issue = ISSUE, trail = passedTrail(r) } = {}) => ({
  change: () => ({ number: 7, headRefOid: HEAD, baseRefName: 'main', url: URL }),
  reviewTrail: () => trail,
  issue: (name, n) => (name === 'acme/notes' && n === 9 ? issue : null),
});

test('the merge guard lets a merge that names the capped head run on the stand-in, and only then', (t) => {
  const r = repo(t, team());
  const named = `gh pr merge 7 --squash --match-head-commit ${HEAD}`;
  r.record(capped());
  // No stand-in recorded: under full autonomy, the denial names the command; with it off, the denial reads as before.
  optIn(r, true);
  const hinted = guard(r, named, guardForge(r)) ?? '';
  assert.match(hinted, /Only the Human decides this/u);
  assert.ok(hinted.includes(`run \`aidrian pr file-findings 7 --issue <issue> --head ${HEAD}\` as its own command`), hinted);
  optIn(r, false);
  const before = guard(r, named, guardForge(r)) ?? '';
  assert.doesNotMatch(before, /file-findings/u, 'full autonomy off: no route to the stand-in');
  // Recorded: the merge runs.
  r.record(capped(OPEN, { entry: ENTRY }));
  optIn(r, true);
  assert.equal(guard(r, named, guardForge(r)), null);
  assert.match(guard(r, 'gh pr merge 7 --squash', guardForge(r)) ?? '', /it stands only for a merge that names its head/u, 'a merge that names no head');
  // A new head voids it: the review of the pushed head has to run.
  assert.match(guard(r, `gh pr merge 7 --squash --match-head-commit ${OLD}`, guardForge(r)) ?? '', /the last review step covered abcdef1, not head 1234567/u);
  for (const [name, over, pattern] of [
    ['a closed issue', { issue: { ...ISSUE, state: 'closed' } }, /cannot stand in for the Human at the round cap: issue acme\/notes#9 is closed/u],
  ]) assert.match(guard(r, named, guardForge(r, over)) ?? '', pattern, name);
  // Full autonomy off on this machine: the entry stands for nothing, and the deny reads as it did with none.
  optIn(r, false);
  assert.equal(guard(r, named, guardForge(r)), before);
  // An open high, its entry written straight into the record.
  r.record(capped([...OPEN, finding('R2-3', 'high')], { entry: { ...ENTRY, findings: [...IDS, 'R2-3'] } }));
  optIn(r, true);
  assert.match(guard(r, named, guardForge(r)) ?? '', /cannot stand in for the Human at the round cap: finding R2-3 is marked security/u);
});
