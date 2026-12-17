import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

// Full autonomy's stand-in at the round cap (lib/review/round-cap-filed.mjs), read at merge: `aidrian pr auto-merge
// --check` and the merge guard take the follow-up issue recorded for the capped head only while everything it rests on
// holds again on the forge. round-cap-filed.test.mjs tests its writer.

import { loadConfig } from '../plugins/aidrian/lib/config.mjs';
import { logPath } from '../plugins/aidrian/lib/dispatch-log.mjs';
import { runAutoMerge } from '../plugins/aidrian/lib/pr-auto-merge.mjs';
import { projectAt } from '../plugins/aidrian/lib/project.mjs';
import { filedStands, guardFiled, ROUND_CAP_FILED } from '../plugins/aidrian/lib/review/round-cap-filed.mjs';
import { emptyState } from '../plugins/aidrian/lib/review/state.mjs';
import { check as mergeCheck } from '../plugins/aidrian/lib/rules/github/merge-review.mjs';
import { card, CHECKS, cliForge, HEAD, OLD, repo, TEAM, trailOf } from './merge-trust-fixture.mjs';
import { BOT, capped, COMMENT, ENTRY, finding, IDS, ISSUE, OPEN, optIn, passedTrail, team, URL } from './round-cap-filed-fixture.mjs';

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
    // An issue or comment that no longer stands is a stale filing: the refusal names the route to a new one. A filing
    // the bot never passed is not: a new one would not stand either.
    const stale = name !== 'no pass of the review bot';
    assert.equal(result.result.why.includes(`file the open findings as one new follow-up issue, run \`aidrian pr file-findings 7 --issue <issue> --head ${HEAD}\``), stale, name);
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

// filedStands in the test's process, over a record of the cap on HEAD with the stand-in recorded, both branches' review
// bot set, and full autonomy on: `edit` changes the record, `over` the trail, the issue, the comment read, or `accepts`.
const policies = { policy: { github: { reviewer: BOT } }, basePolicy: { github: { reviewer: BOT } } };
const TRAIL = trailOf(JSON.stringify(team()), { body: '## Summary\n\nWhy.\n', comments: [card(), COMMENT] });
function stands({ edit = () => {}, trail = TRAIL, issue = ISSUE, comment = () => null, accepts = null } = {}) {
  const state = emptyState(7, 'acme/notes');
  capped(OPEN, { entry: ENTRY })(state);
  edit(state);
  const reads = [];
  const forge = {
    issue: (name, n) => {
      if (issue instanceof Error) throw issue;
      return name === 'acme/notes' && n === 9 ? issue : null;
    },
    comment: (...args) => (reads.push(args), comment(...args)),
  };
  return { ...filedStands({ state, head: HEAD, base: 'main', autonomy: { on: true }, policies, trail, forge, repo: 'acme/notes', url: URL, pr: 7, host: 'github.com', prefix: '', accepts, signoffs: { flows: {} } }), reads };
}

// A low fix_now finding a residual line of the body accepted, as the review step marks it on its pass's list.
const ACCEPTED = { id: 'R1-5', title: 'Export button label is not translated', file: 'src/b.js', line: 3, severity: 'low', likelihood: 'routine', affects: 'operators', cost: 'bounded', disposition: 'fix_now', state: 'accepted', accepted_by: 'residual', pass: 'agent:ux' };
const withAccepted = (state) => (state.passes['agent:ux'] = { head: HEAD, itemized: true, list: [{ ...ACCEPTED }], open: 0 });
const NAMING = `## Summary\n\nWhy.\n\n## Accepted residuals\n\n- ${ACCEPTED.title}: accepted, out of scope here\n`;

test('the stand-in never lets a low finding through once the residual line of the body that accepted it is gone', () => {
  // The merge guard reads the body the review trail gives at the head.
  assert.equal(stands({ edit: withAccepted, trail: { ...TRAIL, body: NAMING } }).problem, undefined);
  const gone = stands({ edit: withAccepted });
  assert.match(gone.problem ?? '', /the body at head abcdef1 no longer names finding R1-5/u);
  assert.equal(gone.refile, undefined, 'a new filing would not let it through');
  // `aidrian pr auto-merge` gives the body it reads at the head itself.
  const read = [];
  const accepts = (entry) => (read.push(entry.id), false);
  assert.match(stands({ edit: withAccepted, trail: { ...TRAIL, body: NAMING }, accepts }).problem ?? '', /no longer names finding R1-5/u);
  assert.deepEqual(read, ['R1-5']);
});

test('the stand-in`s comment past the review trail`s first page of comments is read by its id', () => {
  // A full first page: the trail gives the bot's card and 99 others, not the stand-in's comment, and says it is not whole.
  const others = Array.from({ length: 99 }, (_, i) => ({ ...COMMENT, id: 1000 + i, body: 'thanks' }));
  const trail = { ...TRAIL, comments: [card(), ...others], commentsComplete: false };
  const rest = { id: COMMENT.id, user: { login: 'adrian' }, body: COMMENT.body };
  const found = stands({ trail, comment: (name, id) => (name === 'acme/notes' && id === COMMENT.id ? rest : null) });
  assert.deepEqual(found.substitute, { kind: ROUND_CAP_FILED, head: HEAD, issue: 'acme/notes#9', findings: IDS });
  assert.deepEqual(found.reads, [['acme/notes', 101, { host: 'github.com', pr: 7 }]], 'read once, held to the pull request');
  assert.match(stands({ trail, comment: () => ({ ...rest, user: { login: 'mallory' } }) }).problem ?? '', /is not by the gh user/u);
  assert.match(stands({ trail, comment: () => null }).problem ?? '', /the comment that names the stand-in is not on the pull request/u);
  assert.deepEqual(stands().reads, [], 'a comment the trail holds is not read again');
});

test('a stale filing is one a new filing may replace: a closed or unlabelled issue, or a gone comment, never an unread issue or the bot', () => {
  for (const [name, over] of [
    ['a closed issue', { issue: { ...ISSUE, state: 'closed' } }],
    ['an issue without the label', { issue: { ...ISSUE, labels: [] } }],
    ['a deleted comment', { trail: { ...TRAIL, comments: [card()] } }],
    ['an edited comment', { trail: { ...TRAIL, comments: [card(), { ...COMMENT, body: 'gone' }] } }],
  ]) assert.equal(stands(over).refile, true, name);
  assert.deepEqual([stands({ issue: new Error('HTTP 502') }).refile, stands({ trail: { ...TRAIL, comments: [COMMENT] } }).refile], [undefined, undefined]);
});

test('a stale filing names the route to a new one in the gate and the merge guard, and leaves the judge`s waiver its start window', (t) => {
  const r = repo(t, team({ github: { ...CHECKS, autoMerge: TEAM, reviewer: BOT, unattendedWaiver: { allow: true } } }));
  // Full autonomy and the unattended waiver both on on this machine.
  writeFileSync(path.join(r.dir, '.aidrian.local.json'), JSON.stringify({ github: { autoMerge: 'on', unattendedWaiver: { enabled: true } }, autonomy: { full: { enabled: true } } }));
  const on = projectAt(r.dir);
  const route = `run \`aidrian pr file-findings 7 --issue <issue> --head ${HEAD}\` as its own command`;
  const closed = { issue: { ...ISSUE, state: 'closed' } };
  // The gate names it too: the first test's refusals.
  const state = emptyState(7, 'acme/notes');
  capped(OPEN, { entry: ENTRY })(state);
  const filed = guardFiled({ project: on, state, pr: 7, head: HEAD, named: true, forge: () => guardForge(r, closed), startedAt: 0, now: () => 0 });
  assert.ok(filed.route.includes(`one new open follow-up issue that names pull request #7 and every open finding's id (R2-1, R2-2), ${route}`), filed.route);
  // The judge's waiver after a stale filing: every forge read takes 700 ms, so the filing's view, trail, and issue end
  // past the 1.5 s start window; the waiver keeps the start the filing passed, and takes its view and trail.
  const log = logPath(on, loadConfig(on).config);
  mkdirSync(path.dirname(log), { recursive: true });
  writeFileSync(log, `${JSON.stringify({ event: 'dispatch', ts: '2026-11-18T09:10:00.000Z', session_id: 'sess-judge', dispatcher: 'main', agent_id: 'judge-1', agent_type: 'aidrian:code-reviewer' })}\n`);
  r.record((each) => {
    capped(OPEN, { entry: ENTRY })(each);
    // The findings of this machine's own reviewers, as a verdict waives only theirs.
    each.planNote = { passes: { 'agent:code-reviewer': { stage: 'local' } } };
    each.waivers = [{ head: HEAD, kind: 'round_cap', verdict: 'waive', reason: 'every open finding is a nit', judge: 'code-reviewer', judge_id: 'judge-1', session: 'sess-judge', at: '2026-11-18T09:15:00.000Z' }];
  });
  const clock = { now: 0 };
  const calls = [];
  const forge = Object.fromEntries(Object.entries(guardForge(r, closed)).map(([name, fn]) => [name, (...args) => (calls.push(name), clock.now += 700, fn(...args))]));
  const reason = mergeCheck(`gh pr merge 7 --squash --match-head-commit ${HEAD}`, { cwd: r.dir, env: {}, input: {}, viewPr: () => null, waiverForge: () => forge, startedAt: 0, now: () => clock.now });
  assert.equal(reason, null, 'the judge`s verdict stands');
  assert.deepEqual(calls, ['change', 'reviewTrail', 'issue'], 'the waiver reads no view or trail of its own');
});
