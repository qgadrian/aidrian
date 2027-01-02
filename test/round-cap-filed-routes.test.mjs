import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

// Full autonomy's stand-in at the round cap (lib/review/round-cap-filed.mjs): what its routes name. A filing the merge
// would refuse is never recorded nor named, as when a residual line of the body that accepted a finding is gone, and the
// skills take the wait for the review bot's pass from the gate's `route`, never from a line's words.
// round-cap-filed-holds.test.mjs tests what keeps a recorded filing from standing.

import { loadConfig } from '../plugins/aidrian/lib/config.mjs';
import { logPath } from '../plugins/aidrian/lib/dispatch-log.mjs';
import { projectAt } from '../plugins/aidrian/lib/project.mjs';
import { BOT_WAIT, guardFiled, runFileFindings, waitRoute } from '../plugins/aidrian/lib/review/round-cap-filed.mjs';
import { emptyState, readLocalState } from '../plugins/aidrian/lib/review/state.mjs';
import { check as mergeCheck } from '../plugins/aidrian/lib/rules/github/merge-review.mjs';
import { card, CHECKS, HEAD, repo, TEAM, trailOf } from './merge-trust-fixture.mjs';
import { attendedGate as gate, BOT, capped, COMMENT, ENTRY, guard, guardForge, ISSUE, NAMED, OPEN, optIn, passedTrail, ROUTE, team, URL } from './round-cap-filed-fixture.mjs';

// A low fix_now finding a residual line of the body accepted, and a body that names it, or one that no longer does.
const ACCEPTED = { id: 'R1-5', title: 'Export button label is not translated', file: 'src/b.js', line: 3, severity: 'low', likelihood: 'routine', affects: 'operators', cost: 'bounded', disposition: 'fix_now', state: 'accepted', accepted_by: 'residual', pass: 'agent:ux' };
const NAMING = `## Summary\n\nWhy.\n\n## Accepted residuals\n\n- ${ACCEPTED.title}: accepted, out of scope here\n`;
const GONE = '## Summary\n\nWhy.\n';
const acceptedCap = (state) => {
  capped()(state);
  state.passes['agent:ux'] = { head: HEAD, itemized: true, list: [{ ...ACCEPTED }], open: 0 };
};

test('a body acceptance the body no longer holds keeps the writer from filing, and the gate and the merge guard from naming the route', async (t) => {
  const r = repo(t, team());
  const on = optIn(r, true);
  r.record(acceptedCap);
  const writes = { labels: [], comments: [] };
  const writer = (body) => ({
    visibility: () => 'PRIVATE',
    pull: () => ({ author_association: 'MEMBER', base: { repo: { fork: false } } }),
    change: () => ({ number: 7, headRefOid: HEAD, baseRefName: 'main', url: URL }),
    issue: (name, n) => (name === 'acme/notes' && n === 9 ? ISSUE : null),
    reviewTrail: () => trailOf(r.text, { body }),
    addLabels: (name, n, labels) => writes.labels.push([n, labels]),
    postComment: (name, n, text) => (writes.comments.push(text), { id: 101 }),
    conversationComments: () => [],
    editComment: () => {},
    viewer: () => 'adrian',
  });
  const log = t.mock.method(console, 'log', () => {});
  await assert.rejects(runFileFindings(['7', '--issue', '9'], on, loadConfig(on).config, { forge: writer(GONE), repo: 'acme/notes', prefix: '' }), /the body at head abcdef1 no longer names finding R1-5/u);
  log.mock.restore();
  assert.deepEqual([writes.labels, writes.comments, readLocalState(r.project, 7).substitutes], [[], [], undefined], 'nothing filed, labelled, posted, or recorded');
  // The gate, which reads the body at the head itself, and the merge guard, which reads the trail's: no route while the
  // body no longer names it, and the route once it does.
  const pull = (body) => ({ pull: () => ({ head: { sha: HEAD }, body }) });
  const gone = gate(t, on, { text: r.text, trail: trailOf(r.text, { body: GONE }), over: pull(GONE) });
  assert.equal(gone.code, 1, gone.result.why);
  assert.ok(!gone.result.why.includes(ROUTE), gone.result.why);
  assert.ok(!(guard(r, NAMED, guardForge(trailOf(r.text, { body: GONE }))) ?? '').includes(ROUTE));
  assert.ok(gate(t, on, { text: r.text, trail: trailOf(r.text, { body: NAMING }), over: pull(NAMING) }).result.why.includes(ROUTE));
  assert.ok((guard(r, NAMED, guardForge(trailOf(r.text, { body: NAMING }))) ?? '').includes(ROUTE));
});

test('the autopilot and review loop skills take the next step from the gate`s route field, never its words, and the wait before the judge`s waiver', () => {
  assert.ok(waitRoute({ head: HEAD, why: 'the bot has not passed it' }).includes(`${BOT_WAIT} abcdef1`));
  const flat = (file) => readFileSync(path.join(import.meta.dirname, '../plugins/aidrian/skills', file), 'utf8').replace(/\s+/gu, ' ');
  const phases = flat('autopilot/references/phases.md');
  const cap = phases.slice(phases.indexOf('**The cap**'));
  const wait = cap.indexOf('On `await-bot`');
  assert.ok(wait !== -1, 'autopilot names the wait');
  assert.ok(wait < cap.indexOf('a judge\'s waiver'), 'autopilot handles the wait before the judge\'s waiver');
  assert.match(cap, /take the next step from its `route` alone, never from the words of `why`/u);
  assert.match(cap, /run `route\.command`, then run `aidrian pr auto-merge <n> --check --json` again/u);
  assert.match(cap, /never park the merge, or take the judge's waiver, while the bot's pass is pending/u);
  const plan = flat('pr-review-loop/references/review-plan.md');
  const filing = plan.slice(plan.indexOf('## At the cap: full autonomy files the findings'));
  assert.match(filing, /On `await-bot`, file nothing yet, and neither park the merge nor take a judge's waiver: run `route\.command`/u);
  // The proportion stop sends a session here under the team's auto-merge consent alone, so the section names it too.
  assert.match(filing.slice(0, filing.indexOf('Ask the Human nothing')), /at a `round_limit` with `proportion_stop` also under the team's auto-merge consent alone: take the route under either/u);
  // No skill matches the sentence a refusal carries: branch text in it could match too.
  for (const [name, text] of [['autopilot', phases], ['review loop', plan], ['pr-auto-merge', flat('pr-auto-merge/SKILL.md')]]) assert.ok(!text.includes(BOT_WAIT), name);
  // The review loop's own cap dispatcher, the `round_limit` stop, sends the wait to that section before any judge's waiver.
  const stop = plan.slice(plan.indexOf('- `round_limit`:'), plan.indexOf('## Out of quota'));
  const routed = stop.indexOf('on `file-findings` or `await-bot`, read § At the cap: full autonomy files the findings first');
  assert.ok(routed !== -1, 'the round_limit dispatcher sends the filing and the wait to the filing section');
  assert.match(stop, /take the next step from its `route` alone, never from the words of `why`/u);
  assert.ok(routed < stop.indexOf('read § At the cap: a judge\'s waiver'), 'the review loop handles the wait before the judge\'s waiver');
  assert.ok(routed < stop.indexOf('a judge\'s waiver'), 'no judge\'s waiver is named before the wait');
  // A loop run directly, not under autopilot, consults the gate at round_limit before it asks the Human the cap
  // question, so full autonomy files the findings there too.
  const check = stop.indexOf('run `aidrian pr auto-merge <n> --check --json`');
  const ask = stop.indexOf('ask the Human that question');
  assert.ok(check !== -1, 'the round_limit dispatcher runs the gate');
  assert.ok(ask !== -1, 'the round_limit dispatcher still asks the cap question');
  const sentence = stop.slice(stop.lastIndexOf('. ', check) + 2, stop.indexOf('. ', check));
  assert.doesNotMatch(sentence, /autopilot/u, `every loop runs the gate, not only one under autopilot: ${sentence}`);
  assert.ok(check < ask, 'the gate runs before the cap question');
  assert.ok(routed < ask, 'the filing and the wait come before the cap question');
});

test('a filing recorded ends every review loop as a sign-off does: through the ready step and pr-auto-merge, never a plain merge', () => {
  const plan = readFileSync(path.join(import.meta.dirname, '../plugins/aidrian/skills/pr-review-loop/references/review-plan.md'), 'utf8').replace(/\s+/gu, ' ');
  for (const title of ['the Human leaves it to the session', "a judge's waiver"]) {
    const section = plan.split(`## At the cap: ${title} `)[1]?.split('## ')[0];
    assert.match(section, /^If the host forbids merging or lacks `pr-auto-merge`, stop here before .*?leave the merge to the Human\./u);
    assert.ok(section.indexOf('leave the merge to the Human') < section.indexOf('gh pr merge'));
  }
  const start = plan.indexOf('## At the cap: full autonomy files the findings');
  const filing = plan.slice(start, plan.indexOf('## ', start + 3));
  // A draft cannot merge, and the loop's step 7 owns readiness, product feedback, and the merge.
  assert.doesNotMatch(filing, /gh pr merge/u, 'the filing section never merges directly');
  const after = filing.slice(filing.indexOf('The recorded filing ends the loop as a sign-off does, in every loop'));
  assert.ok(after.length < filing.length, 'the filing ends every loop, not only one under autopilot');
  assert.match(after, /A loop run directly goes on to its step 7: readiness and product feedback, `gh pr ready <n>` when that step allows it, then the `pr-auto-merge` skill/u);
  assert.match(after, /then the `pr-auto-merge` skill only if available and permitted\. Otherwise report the reviewed head and leave the merge to the Human/u);
  assert.match(after, /A loop another skill or agent runs returns there: marking it ready and merging stay the caller's steps/u);
});

// The default branch's config with its residuals section renamed: a line under the old heading no longer accepts.
const RENAMED = JSON.stringify(team({ github: { ...CHECKS, autoMerge: TEAM, reviewer: BOT, pullRequest: { residuals: { section: 'Known gaps', fields: ['Why'] } } } }));
const UNDER_NEW = NAMING.replace('## Accepted residuals', '## Known gaps');

test('the gate judges a body acceptance under the residuals section of the policies the review trail gives, as the writer and the merge guard do', (t) => {
  const r = repo(t, team());
  const on = optIn(r, true);
  const pull = (body) => ({ pull: () => ({ head: { sha: HEAD }, body }) });
  // Read first, the base keeps the old section; the trail, read after, gives the renamed one.
  r.record(acceptedCap);
  const old = gate(t, on, { text: r.text, trail: trailOf(RENAMED, { body: NAMING }), over: pull(NAMING) });
  assert.equal(old.code, 1, old.result.why);
  assert.ok(!old.result.why.includes(ROUTE), `no route to a filing the writer refuses: ${old.result.why}`);
  assert.ok(!(guard(r, NAMED, guardForge(trailOf(RENAMED, { body: NAMING }))) ?? '').includes(ROUTE));
  assert.ok(gate(t, on, { text: r.text, trail: trailOf(RENAMED, { body: UNDER_NEW }), over: pull(UNDER_NEW) }).result.why.includes(ROUTE), 'the route under the trail\'s section');
  // A filing recorded: it stands only while the body names the acceptance under the trail's section.
  r.record((state) => {
    acceptedCap(state);
    state.substitutes = [ENTRY];
  });
  const comments = [card(), COMMENT];
  const held = gate(t, on, { text: r.text, trail: trailOf(RENAMED, { body: NAMING, comments }), over: pull(NAMING) });
  assert.deepEqual([held.code, held.result.substitutes], [1, undefined], held.result.why);
  assert.match(held.result.why, /cannot stand in for the Human: the body at head abcdef1 no longer names finding R1-5/u);
  const stands = gate(t, on, { text: r.text, trail: trailOf(RENAMED, { body: UNDER_NEW, comments }), over: pull(UNDER_NEW) });
  assert.equal(stands.code, 0, stands.result.why ?? 'the gate failed (exit 3)');
  assert.deepEqual(stands.result.substitutes?.map((each) => [each.kind, each.issue]), [['round-cap-filed', 'acme/notes#9']], 'the filing stands under the trail\'s section');
});

test('only a pending review bot pass names the wait: a bot unset, or one whose review of the head did not pass, names neither route', (t) => {
  const r = repo(t, team());
  const on = optIn(r, true);
  r.record(capped(OPEN));
  const unset = JSON.stringify(team({ github: { ...CHECKS, autoMerge: TEAM, reviewer: null } }));
  for (const [name, trail, waits] of [
    ['pending: no review or card of the head yet', trailOf(r.text, { comments: [] }), true],
    ['unset', trailOf(unset, { comments: [] }), false],
    ['failed: its card finished with a finding unresolved', trailOf(r.text, { comments: [card(HEAD, { unresolved: true })] }), false],
    ['failed: it reviewed the head without approving', trailOf(r.text, { comments: [], reviews: [{ login: BOT, bot: true, commit: HEAD, state: 'COMMENTED' }] }), false],
  ]) {
    const refused = gate(t, on, { text: r.text, trail });
    assert.equal(refused.code, 1, `${name}: ${refused.result.why}`);
    const denied = guard(r, NAMED, guardForge(trail)) ?? '';
    for (const [where, line] of [['the gate', refused.result.why], ['the merge guard', denied]]) {
      assert.ok(!line.includes(ROUTE), `${name}, ${where}: ${line}`);
      assert.equal(line.includes(`${BOT_WAIT} abcdef1`), waits, `${name}, ${where}: ${line}`);
    }
  }
});

test('a stale filing names the route to a new one in the gate and the merge guard, and leaves the judge`s waiver its start window', (t) => {
  const r = repo(t, team({ github: { ...CHECKS, autoMerge: TEAM, reviewer: BOT, unattendedWaiver: { allow: true } } }));
  // Full autonomy and the unattended waiver both on on this machine.
  writeFileSync(path.join(r.dir, '.aidrian.local.json'), JSON.stringify({ github: { autoMerge: 'on', unattendedWaiver: { enabled: true } }, autonomy: { full: { enabled: true } } }));
  const on = projectAt(r.dir);
  const route = `run \`aidrian pr file-findings 7 --issue <issue> --head ${HEAD}\` as its own command`;
  const stale = { ...guardForge(passedTrail(r)), issue: (name, n) => (name === 'acme/notes' && n === 9 ? { ...ISSUE, state: 'closed' } : null) };
  // The gate names it too: the refusals of round-cap-filed-merge.test.mjs's first test.
  const state = emptyState(7, 'acme/notes');
  capped(OPEN, { entry: ENTRY })(state);
  const filed = guardFiled({ project: on, state, pr: 7, head: HEAD, named: true, forge: () => stale, startedAt: 0, now: () => 0 });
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
  const forge = Object.fromEntries(Object.entries(stale).map(([name, fn]) => [name, (...args) => (calls.push(name), clock.now += 700, fn(...args))]));
  const reason = mergeCheck(NAMED, { cwd: r.dir, env: {}, input: {}, viewPr: () => null, waiverForge: () => forge, startedAt: 0, now: () => clock.now });
  assert.equal(reason, null, 'the judge`s verdict stands');
  assert.deepEqual(calls, ['change', 'reviewTrail', 'issue'], 'the waiver reads no view or trail of its own');
});
