import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

// Full autonomy's stand-in at the round cap (lib/review/round-cap-filed.mjs) decides the round cap alone: what it rests
// on is read again at merge, in `aidrian pr auto-merge` and the merge guard alike, attended or not. A sign-off the Human
// owes on the head, a retargeted base, a comment read that fails, a review bot that has not passed, and an edited
// comment each keep it from standing, or from being routed to. round-cap-filed-merge.test.mjs tests the rest.

import { loadConfig } from '../plugins/aidrian/lib/config.mjs';
import { logPath } from '../plugins/aidrian/lib/dispatch-log.mjs';
import { runAutoMerge } from '../plugins/aidrian/lib/pr-auto-merge.mjs';
import { projectAt } from '../plugins/aidrian/lib/project.mjs';
import { recordHumanSignoff } from '../plugins/aidrian/lib/review/merge-trust.mjs';
import { commentBody, filedStands, ROUND_CAP_FILED } from '../plugins/aidrian/lib/review/round-cap-filed.mjs';
import { emptyState } from '../plugins/aidrian/lib/review/state.mjs';
import { check as mergeCheck } from '../plugins/aidrian/lib/rules/github/merge-review.mjs';
import { card, CHECKS, cliForge, HEAD, PAYMENTS, repo, TEAM, trailOf } from './merge-trust-fixture.mjs';
import { BOT, capped, COMMENT, ENTRY, IDS, ISSUE, ISSUE_URL, OPEN, optIn, team, URL } from './round-cap-filed-fixture.mjs';

const NAMED = `gh pr merge 7 --squash --match-head-commit ${HEAD}`;
const ROUTE = `run \`aidrian pr file-findings 7 --issue <issue> --head ${HEAD}\``;
// The team's config on GitHub once it added a flow the Human signs off, whose files the pull request changes.
const PAID = JSON.stringify(team({ review: { record: 'local', flows: { payments: PAYMENTS } } }));
const PAY_FILES = { files: [{ path: 'src/pay/charge.js', changeType: 'MODIFIED' }], filesTotal: 1 };

// The gate over the fixture's forge, with config `text` on both branches, `trail` as the review trail, and `files` the
// changed paths; `unattended` whether no Human attends. The host confirms a judge's dispatch, as Claude Code's does.
const CONFIRMS = { name: 'claude-code', capabilities: { judgeDispatch: true } };
function gate(t, project, { text, trail, files = ['src/app.js'], unattended = false, comment = null }) {
  const out = [];
  t.mock.method(console, 'log', (line) => out.push(line));
  t.mock.method(console, 'error', () => {});
  const forge = { ...cliForge(text, { trail, files }).forge, issue: (name, n) => (name === 'acme/notes' && n === 9 ? ISSUE : null), ...(comment ? { comment } : {}) };
  const code = runAutoMerge(['7', '--json'], project, { forge, unattended: () => unattended, runHost: CONFIRMS });
  t.mock.restoreAll();
  return { code, result: JSON.parse(out.join('\n')) };
}

// The merge guard in a session a Human attends, its forge reads through `forge` (the waiver's seam).
const guard = (r, command, forge) => {
  const at = Date.now();
  return mergeCheck(command, { cwd: r.dir, env: {}, input: {}, viewPr: () => ({ number: 7, headRefOid: HEAD, baseRefName: 'main', url: URL }), waiverForge: () => forge, startedAt: at, now: () => at });
};
const guardForge = (trail) => ({
  change: () => ({ number: 7, headRefOid: HEAD, baseRefName: 'main', url: URL }),
  reviewTrail: () => trail,
  issue: (name, n) => (name === 'acme/notes' && n === 9 ? ISSUE : null),
});

test('a sign-off the Human owes on the head, required after the cap, keeps the stand-in from merging in the gate and the merge guard, attended or not', (t) => {
  const r = repo(t, team());
  const on = optIn(r, true);
  r.record(capped(OPEN, { entry: ENTRY }));
  const trail = trailOf(PAID, { comments: [card(), COMMENT], ...PAY_FILES });
  const owed = /it never stands in for a sign-off the Human owes, and flow payments needs the Human's sign-off on head abcdef1 \(it changes a file of the flow\)/u;
  for (const unattended of [false, true]) {
    const held = gate(t, on, { text: PAID, trail, files: ['src/pay/charge.js'], unattended });
    assert.deepEqual([held.code, held.result.substitutes], [1, undefined], `unattended: ${unattended}`);
    assert.match(held.result.why, owed, `unattended: ${unattended}`);
  }
  assert.match(guard(r, NAMED, guardForge(trail)) ?? '', owed);
  // Once the Human signed off on the head, the stand-in merges again.
  recordHumanSignoff({ repo: 'acme/notes', pr: 7, flow: 'payments', head: HEAD, by: 'the Human' });
  assert.equal(gate(t, on, { text: PAID, trail, files: ['src/pay/charge.js'] }).code, 0);
  assert.equal(guard(r, NAMED, guardForge(trail)), null);
});

test('the gate never takes the stand-in under the policy of a base the pull request was retargeted from', (t) => {
  const r = repo(t, team());
  const on = optIn(r, true);
  r.record(capped(OPEN, { entry: ENTRY }));
  // The view still reads main, whose policy allows full autonomy; the trail reads release, whose policy does not.
  const off = JSON.stringify(team({ autonomy: { full: { allow: false } } }));
  const text = JSON.stringify(team());
  const trail = trailOf(text, { comments: [card(), COMMENT], base: 'release', branches: { default: { name: 'main', pointer: null, config: text, knowledge: null }, base: { name: 'release', pointer: null, config: off } } });
  const held = gate(t, on, { text, trail });
  assert.deepEqual([held.code, held.result.substitutes], [1, undefined]);
  assert.match(held.result.why, /the review trail reads its base as release, not main/u);
});

test('a comment read that fails refuses the stand-in and leaves the judge`s waiver to the gate', (t) => {
  const r = repo(t, team({ github: { ...CHECKS, autoMerge: TEAM, reviewer: BOT, unattendedWaiver: { allow: true } } }));
  writeFileSync(path.join(r.dir, '.aidrian.local.json'), JSON.stringify({ github: { autoMerge: 'on', unattendedWaiver: { enabled: true } }, autonomy: { full: { enabled: true } } }));
  const on = projectAt(r.dir);
  const log = logPath(on, loadConfig(on).config);
  mkdirSync(path.dirname(log), { recursive: true });
  writeFileSync(log, `${JSON.stringify({ event: 'dispatch', ts: '2026-11-18T09:10:00.000Z', session_id: 'sess-judge', dispatcher: 'main', agent_id: 'judge-1', agent_type: 'aidrian:code-reviewer' })}\n`);
  r.record((state) => {
    capped(OPEN, { entry: ENTRY })(state);
    state.planNote = { passes: { 'agent:code-reviewer': { stage: 'local' } } };
    state.waivers = [{ head: HEAD, kind: 'round_cap', verdict: 'waive', reason: 'every open finding is a nit', judge: 'code-reviewer', judge_id: 'judge-1', session: 'sess-judge', at: '2026-11-18T09:15:00.000Z' }];
  });
  // A full first page of comments without the stand-in's, whose read by its id fails.
  const others = Array.from({ length: 99 }, (_, i) => ({ ...COMMENT, id: 1000 + i, body: 'thanks' }));
  const trail = trailOf(r.text, { comments: [card(), ...others], commentsComplete: false });
  const result = gate(t, on, { text: r.text, trail, comment: () => {
    throw new Error('HTTP 502');
  } });
  assert.equal(result.code, 0, result.result.why);
  assert.deepEqual([result.result.waived, result.result.substitutes], [true, undefined]);
});

test('with no stand-in recorded, the gate and the merge guard name the filing only once the review bot passed the head, and waiting for it before', (t) => {
  const r = repo(t, team());
  const on = optIn(r, true);
  r.record(capped());
  const wait = /wait for the review bot's pass of head abcdef1/u;
  const unpassed = trailOf(r.text, { comments: [] });
  const early = gate(t, on, { text: r.text, trail: unpassed });
  assert.equal(early.code, 1);
  assert.ok(!early.result.why.includes(ROUTE), early.result.why);
  assert.match(early.result.why, wait);
  const denied = guard(r, NAMED, guardForge(unpassed)) ?? '';
  assert.ok(!denied.includes(ROUTE), denied);
  assert.match(denied, wait);
  // A sign-off the Human owes: no route to a filing that could not stand.
  const owed = gate(t, on, { text: PAID, trail: trailOf(PAID, PAY_FILES), files: ['src/pay/charge.js'] });
  assert.ok(!owed.result.why.includes(ROUTE), owed.result.why);
  // The bot passed: both name the filing.
  const passed = trailOf(r.text);
  assert.ok(gate(t, on, { text: r.text, trail: passed }).result.why.includes(ROUTE));
  assert.ok((guard(r, NAMED, guardForge(passed)) ?? '').includes(ROUTE));
});

// filedStands in the test's process, over a record of the cap on HEAD with the stand-in recorded, both branches' review
// bot set, full autonomy on, and no flow the Human signs off.
const policies = { policy: { github: { reviewer: BOT } }, basePolicy: { github: { reviewer: BOT } }, policyFiles: [] };
const stands = (trail, forge = {}) => {
  const state = emptyState(7, 'acme/notes');
  capped(OPEN, { entry: ENTRY })(state);
  return filedStands({ state, head: HEAD, base: 'main', autonomy: { on: true }, policies, trail, forge: { issue: () => ISSUE, ...forge }, repo: 'acme/notes', url: URL, pr: 7, host: 'github.com', prefix: '', signoffs: { flows: {} } });
};

test('a comment edited to drop a finding id or the filing it attests no longer stands in for the Human', () => {
  const trail = (body) => trailOf(JSON.stringify(team()), { comments: [card(), { ...COMMENT, body }] });
  assert.deepEqual(stands(trail(COMMENT.body)).substitute, { kind: ROUND_CAP_FILED, head: HEAD, issue: 'acme/notes#9', findings: IDS });
  for (const [name, body] of [
    ['no finding ids', COMMENT.body.replace('R2-1, R2-2', 'the findings')],
    ['one id dropped', commentBody({ head: HEAD, issue: 'acme/notes#9', url: ISSUE_URL, ids: ['R2-2'] })],
    ['no filing statement', COMMENT.body.split('\n').filter((line) => !line.startsWith('**Round cap')).join('\n')],
  ]) {
    const result = stands(trail(body));
    assert.equal(result.substitute, undefined, name);
    assert.match(result.problem ?? '', /no longer says what was filed/u, name);
    assert.equal(result.refile, true, name);
  }
});

test('a comment read that fails is a refusal of the stand-in, not an error, and no stale filing', () => {
  const others = Array.from({ length: 99 }, (_, i) => ({ ...COMMENT, id: 1000 + i, body: 'thanks' }));
  const trail = trailOf(JSON.stringify(team()), { comments: [card(), ...others], commentsComplete: false });
  const result = stands(trail, { comment: () => {
    throw new Error('HTTP 502\nmore');
  } });
  assert.deepEqual([result.substitute, result.refile], [undefined, undefined]);
  assert.match(result.problem ?? '', /the comment that names the stand-in could not be read \(HTTP 502\)/u);
});
