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
import { HEAD, repo, trailOf } from './merge-trust-fixture.mjs';
import { attendedGate as gate, capped, guard, guardForge, ISSUE, NAMED, optIn, ROUTE, team, URL } from './round-cap-filed-fixture.mjs';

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
});
