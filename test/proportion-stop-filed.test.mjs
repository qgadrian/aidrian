import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

// The round cap's stand-in at the proportion stop (lib/review/round-cap-filed.mjs capConsent, docs/config.md#the-proportion-stop):
// the overflow a review stopped on is filed and merges under the team's auto-merge consent as well as under full
// autonomy, while a cap reached at github.maxReviewRounds still asks for full autonomy. A stage the Human took over from
// an out-of-quota reviewer and has not signed off holds both caps. round-cap-filed*.test.mjs test the stand-in itself.

import { loadConfig } from '../plugins/aidrian/lib/config.mjs';
import { runAutoMerge } from '../plugins/aidrian/lib/pr-auto-merge.mjs';
import { commentBody, fileableAtCap, runFileFindings } from '../plugins/aidrian/lib/review/round-cap-filed.mjs';
import { emptyState } from '../plugins/aidrian/lib/review/state.mjs';
import { capProblem } from '../plugins/aidrian/lib/review/waiver.mjs';
import { card, cliForge, HEAD, repo, SESSION } from './merge-trust-fixture.mjs';
import { capped, COMMENT, CONFIRMS, ENTRY, guard, IDS, ISSUE, NAMED, OPEN, optIn, passedTrail, ROUTE, team, URL } from './round-cap-filed-fixture.mjs';

// A team that allows auto-merge and not full autonomy.
const autoMergeOnly = () => team({ autonomy: { full: { allow: false } } });
// The review of HEAD stopped at the proportion stop with the fixture's findings open, its cause marked.
const stopped = (entry = null) => (state) => {
  capped(OPEN, { entry })(state);
  state.outcome.cap.proportion = true;
};
const STOP_COMMENT = { ...COMMENT, body: commentBody({ head: HEAD, issue: ENTRY.issue, url: ENTRY.url, ids: IDS, proportion: true }) };

function gate(t, project, r, { trail = passedTrail(r) } = {}) {
  const out = [];
  t.mock.method(console, 'log', (line) => out.push(line));
  t.mock.method(console, 'error', () => {});
  const forge = { ...cliForge(r.text, { trail }).forge, issue: (name, n) => (name === 'acme/notes' && n === 9 ? ISSUE : null) };
  const code = runAutoMerge(['7', '--json'], project, { forge, unattended: () => true, held: () => ({ root: project.root }), runHost: CONFIRMS, session: SESSION });
  t.mock.restoreAll();
  return { code, result: JSON.parse(out.join('\n')) };
}

const guardForge = (trail) => ({
  change: () => ({ number: 7, headRefOid: HEAD, baseRefName: 'main', url: URL }),
  reviewTrail: () => trail,
  issue: (name, n) => (name === 'acme/notes' && n === 9 ? ISSUE : null),
});

test('at the proportion stop the team\'s auto-merge consent backs the filing at merge, where the round cap asks for full autonomy', (t) => {
  // process-proof: the gate reads the team's consent from the config a real repository's branches commit.
  const r = repo(t, autoMergeOnly());
  const project = optIn(r, false);
  r.record(stopped());
  const routed = gate(t, project, r);
  assert.equal(routed.code, 1);
  assert.ok(routed.result.why.includes(ROUTE), routed.result.why);
  assert.match(routed.result.why, /under the team's auto-merge consent or full autonomy/u);
  r.record(capped());
  assert.ok(!gate(t, project, r).result.why.includes('file-findings'), 'a round cap: full autonomy is off, so no route');
  r.record(stopped(ENTRY));
  const passed = gate(t, project, r, { trail: passedTrail(r, [card(), STOP_COMMENT]) });
  assert.equal(passed.code, 0, passed.result.why);
  r.record(capped(OPEN, { entry: ENTRY }));
  assert.match(gate(t, project, r).result.why, /cannot stand in for the Human: full autonomy is off/u, 'the same filing at the round cap');
});

test('the merge guard takes the proportion stop\'s filing under the auto-merge consent, with this machine\'s full autonomy off', (t) => {
  // process-proof: the merge guard reads this machine's switch and the project's folder from a real checkout.
  const r = repo(t, autoMergeOnly());
  optIn(r, false);
  r.record(stopped());
  const hinted = guard(r, NAMED, guardForge(passedTrail(r))) ?? '';
  assert.ok(hinted.includes(ROUTE), hinted);
  r.record(stopped(ENTRY));
  assert.equal(guard(r, NAMED, guardForge(passedTrail(r, [card(), STOP_COMMENT]))), null);
  r.record(capped(OPEN, { entry: ENTRY }));
  assert.notEqual(guard(r, NAMED, guardForge(passedTrail(r))), null, 'a round cap still asks for full autonomy');
});

test('aidrian pr file-findings files the proportion stop\'s overflow under the auto-merge consent alone', async (t) => {
  // process-proof: the writer reads the project's git user for the entry it records.
  const r = repo(t, autoMergeOnly());
  const project = optIn(r, false);
  const run = async () => {
    const comments = [];
    const forge = {
      visibility: () => 'PRIVATE',
      pull: () => ({ author_association: 'MEMBER', base: { repo: { fork: false } } }),
      change: () => ({ number: 7, headRefOid: HEAD, baseRefName: 'main', url: URL }),
      issue: (name, n) => (name === 'acme/notes' && n === 9 ? ISSUE : null),
      reviewTrail: () => passedTrail(r, [card()]),
      addLabels: () => {},
      postComment: (_name, _n, body) => (comments.push(body), { id: 101 }),
      conversationComments: () => [],
      editComment: () => {},
      viewer: () => 'adrian',
    };
    const log = t.mock.method(console, 'log', () => {});
    try {
      return { code: await runFileFindings(['7', '--issue', '9'], project, loadConfig(project).config, { forge, repo: 'acme/notes', prefix: '' }), comments };
    } finally {
      log.mock.restore();
    }
  };
  r.record(capped());
  await assert.rejects(run(), /full autonomy is off/u, 'a round cap still asks for full autonomy');
  r.record(stopped());
  const filed = await run();
  assert.equal(filed.code, 0);
  assert.match(filed.comments[0], /stopped at the proportion stop/u);
});

test('a stage the Human took over and has not signed off holds the round cap and the proportion stop alike', () => {
  const at = (edit) => {
    const state = emptyState(7, 'acme/notes');
    edit(state);
    return state;
  };
  const takeover = (state) => (state.quotaStops = [{ head: HEAD, stage: 'independent', reviewer: 'codex-local', passes: [], reason: 'limit', at: '2026-11-18T08:00:00.000Z', choice: 'human' }]);
  for (const cap of [capped(), stopped()]) {
    assert.equal(fileableAtCap(at(cap), HEAD).ok, true);
    const held = at((state) => (cap(state), takeover(state)));
    assert.match(fileableAtCap(held, HEAD).why, /waits for the Human's sign-off of a stage they took over/u);
    assert.match(capProblem(at((state) => (capped()(state), takeover(state))), HEAD) ?? '', /took over the independent stage/u);
    const inCause = at((state) => (cap(state), (state.outcome.cap.takeover = ['independent'])));
    assert.match(fileableAtCap(inCause, HEAD).why, /waits for the Human's sign-off/u, 'named by the cause alone');
    const signed = at((state) => (cap(state), takeover(state), (state.quotaStops[0].signoff = { by: 'Tester', at: '2026-11-18T08:30:00.000Z' })));
    assert.equal(fileableAtCap(signed, HEAD).ok, true, 'signed off');
  }
});
