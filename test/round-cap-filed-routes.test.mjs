import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

// Full autonomy's stand-in at the round cap (lib/review/round-cap-filed.mjs): what its routes name. A filing the merge
// would refuse is never recorded nor named, as when a residual line of the body that accepted a finding is gone, and the
// wait for the review bot's pass is one stable phrase the skills that read the gate act on.
// round-cap-filed-holds.test.mjs tests what keeps a recorded filing from standing.

import { loadConfig } from '../plugins/aidrian/lib/config.mjs';
import { BOT_WAIT, runFileFindings, waitRoute } from '../plugins/aidrian/lib/review/round-cap-filed.mjs';
import { readLocalState } from '../plugins/aidrian/lib/review/state.mjs';
import { card, CHECKS, HEAD, repo, TEAM, trailOf } from './merge-trust-fixture.mjs';
import { attendedGate as gate, BOT, capped, COMMENT, ENTRY, guard, guardForge, ISSUE, NAMED, OPEN, optIn, ROUTE, team, URL } from './round-cap-filed-fixture.mjs';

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

test('the wait for the review bot is one stable phrase, which the autopilot and review loop skills handle before the judge`s waiver', () => {
  assert.ok(waitRoute({ head: HEAD, why: 'the bot has not passed it' }).includes(`${BOT_WAIT} abcdef1`));
  const flat = (file) => readFileSync(path.join(import.meta.dirname, '../plugins/aidrian/skills', file), 'utf8').replace(/\s+/gu, ' ');
  const phases = flat('autopilot/references/phases.md');
  const cap = phases.slice(phases.indexOf('**The cap**'));
  const wait = cap.indexOf(BOT_WAIT);
  assert.ok(wait !== -1, 'autopilot names the wait');
  assert.ok(wait < cap.indexOf('a judge\'s waiver'), 'autopilot handles the wait before the judge\'s waiver');
  assert.match(cap, /`aidrian pr await-review <n>`, then run `aidrian pr auto-merge <n> --check` again/u);
  assert.match(cap, /never park the merge, or take the judge's waiver, while the bot's pass is pending/u);
  const plan = flat('pr-review-loop/references/review-plan.md');
  const filing = plan.slice(plan.indexOf('## At the cap: full autonomy files the findings'));
  assert.ok(filing.includes(BOT_WAIT), 'the review loop names the wait');
  assert.match(filing, /`aidrian pr await-review <n>`, then ask the gate again/u);
  // The review loop's own cap dispatcher, the `round_limit` stop, sends the wait to that section before any judge's waiver.
  const stop = plan.slice(plan.indexOf('- `round_limit`:'), plan.indexOf('## Out of quota'));
  const routed = stop.indexOf(BOT_WAIT);
  assert.ok(routed !== -1, 'the round_limit dispatcher matches the wait');
  assert.ok(stop.slice(routed).startsWith(`${BOT_WAIT}\`, read § At the cap: full autonomy files the findings first`), 'it sends the wait to the filing section');
  assert.ok(routed < stop.indexOf('read § At the cap: a judge\'s waiver'), 'the review loop handles the wait before the judge\'s waiver');
  assert.ok(routed < stop.indexOf('a judge\'s waiver'), 'no judge\'s waiver is named before the wait');
  // A loop run directly, not under autopilot, consults the gate at round_limit before it asks the Human the cap
  // question, so full autonomy files the findings there too.
  const check = stop.indexOf('run `aidrian pr auto-merge <n> --check`');
  const ask = stop.indexOf('ask the Human that question');
  assert.ok(check !== -1, 'the round_limit dispatcher runs the gate');
  assert.ok(ask !== -1, 'the round_limit dispatcher still asks the cap question');
  const sentence = stop.slice(stop.lastIndexOf('. ', check) + 2, stop.indexOf('. ', check));
  assert.doesNotMatch(sentence, /autopilot/u, `every loop runs the gate, not only one under autopilot: ${sentence}`);
  assert.ok(check < ask, 'the gate runs before the cap question');
  const files = stop.indexOf('`aidrian pr file-findings`');
  assert.ok(files !== -1, 'the round_limit dispatcher matches the filing route');
  assert.ok(files < ask, 'the filing route is matched before the cap question');
  assert.ok(routed < ask, 'the wait is matched before the cap question');
});

test('a filing recorded ends every review loop as a sign-off does: through the ready step and pr-auto-merge, never a plain merge', () => {
  const plan = readFileSync(path.join(import.meta.dirname, '../plugins/aidrian/skills/pr-review-loop/references/review-plan.md'), 'utf8').replace(/\s+/gu, ' ');
  const start = plan.indexOf('## At the cap: full autonomy files the findings');
  const filing = plan.slice(start, plan.indexOf('## ', start + 3));
  // A draft cannot merge, and the loop's step 7 owns readiness, product feedback, and the merge.
  assert.doesNotMatch(filing, /gh pr merge/u, 'the filing section never merges directly');
  const after = filing.slice(filing.indexOf('The recorded filing ends the loop as a sign-off does, in every loop'));
  assert.ok(after.length < filing.length, 'the filing ends every loop, not only one under autopilot');
  assert.match(after, /A loop run directly goes on to its step 7: readiness and product feedback, `gh pr ready <n>` when that step allows it, then the `pr-auto-merge` skill/u);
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
