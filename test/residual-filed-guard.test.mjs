import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

// Full autonomy's residual stand-in (lib/review/residual-filed.mjs) at merge: a merge no Human attends of a head the
// review step holds a finding of waits for the Human unless a standing entry covers every one; the entry stands only
// with every other acceptance read again, and the base's decision records when the base moved; and the gate names the
// route only where the writer would record, or the wait for the bot where it is pending. residual-filed-merge.test.mjs
// tests the main path.

import { check as mergeCheck } from '../plugins/aidrian/lib/rules/github/merge-review.mjs';
import { BOT_WAIT } from '../plugins/aidrian/lib/review/round-cap-filed.mjs';
import { guardResidual } from '../plugins/aidrian/lib/review/residual-filed.mjs';
import { readLocalState } from '../plugins/aidrian/lib/review/state.mjs';
import { card, CHECKS, HEAD, repo, TEAM, trailOf } from './merge-trust-fixture.mjs';
import { COMMENT, FILES, gitReads, ISSUE, received, standIn, T0 } from './residual-filed-fixture.mjs';
import { attendedGate, BOT, optIn, passedTrail, team, URL } from './round-cap-filed-fixture.mjs';

const ROUTE = 'run `aidrian pr file-residuals 7 --brief` as its own command';
const forgeOf = (trail) => () => ({
  change: () => ({ number: 7, headRefOid: HEAD, baseRefName: 'main', url: URL }),
  reviewTrail: () => trail,
  issue: (name, n) => (name === 'acme/notes' && n === 9 ? ISSUE : null),
});
const guard = (project, trail, { state = readLocalState(project, 7), reads = null } = {}) => {
  const at = Date.now();
  return guardResidual({ project, state, pr: 7, head: HEAD, forge: forgeOf(trail), startedAt: at, now: () => at, reads });
};
// The merge guard for a session no Human attends, its forge reads through the trail given.
const unattendedMerge = (r, trail) => {
  const at = Date.now();
  const forge = forgeOf(trail);
  return mergeCheck(`gh pr merge https://github.com/acme/notes/pull/7 --squash --match-head-commit ${HEAD}`, {
    cwd: r.dir, env: {}, input: { session_id: 'unattended-1' }, viewPr: () => ({ number: 7, headRefOid: HEAD, baseRefName: 'main', url: URL }),
    unattendedMark: () => ({ root: r.dir }), waiverForge: forge, trustForge: forge, startedAt: at, now: () => at,
  }) ?? '';
};

test('the merge guard refuses a merge no Human attends while the step holds a finding no standing residual entry covers, missing or stale', async (t) => {
  const r = repo(t, team());
  r.record(received());
  const on = optIn(r, true);
  const trail = trailOf(r.text, { comments: [card(), COMMENT] });
  const held = /no Human attends this session.*the review step accepted R2-1, which only the Human lets merge, and no residual stand-in stands for head abcdef1: none is recorded at or after the review's outcome/su;
  assert.match(unattendedMerge(r, trail), held, 'no entry');
  await standIn(t, r, on, passedTrail(r, [card()]));
  assert.doesNotMatch(unattendedMerge(r, trail), /residual stand-in/u, 'a standing entry');
  // Another review step on the same head moved the outcome past the entry: it is stale.
  const stale = readLocalState(r.project, 7);
  r.record((state) => Object.assign(state, stale, { outcome: { ...stale.outcome, at: '2026-11-18T10:00:00.000Z' } }));
  assert.match(unattendedMerge(r, trail), held, 'a stale entry');
  assert.equal(readLocalState(r.project, 7).outcome.at > T0, true);
});

// A low fix_now finding a residual line of the body accepted, beside the table acceptance the stand-in files.
const ACCEPTED = { id: 'R1-5', title: 'Export button label is not translated', file: 'src/b.js', line: 3, severity: 'low', likelihood: 'routine', affects: 'operators', cost: 'bounded', disposition: 'fix_now', state: 'accepted', accepted_by: 'residual', pass: 'agent:ux' };
const NAMING = `## Summary\n\nWhy.\n\n## Accepted residuals\n\n- ${ACCEPTED.title}: accepted, out of scope here\n`;
const RENAMED = JSON.stringify(team({ github: { ...CHECKS, autoMerge: TEAM, reviewer: BOT, pullRequest: { residuals: { section: 'Known gaps', fields: ['Why'] } } } }));

test('a standing entry stands only with every other acceptance read again: a body edit, or a residuals section renamed, refuses the merge', async (t) => {
  const r = repo(t, team());
  r.record((state) => {
    received()(state);
    state.passes['agent:ux'] = { head: HEAD, itemized: true, list: [{ ...ACCEPTED }], open: 0 };
  });
  const on = optIn(r, true);
  const { filed } = await standIn(t, r, on, trailOf(r.text, { body: NAMING, comments: [card()] }));
  assert.equal(filed.code, 0);
  const comments = [card(), COMMENT];
  assert.deepEqual(guard(on, trailOf(r.text, { body: NAMING, comments })), { allow: true });
  assert.match(guard(on, trailOf(r.text, { body: '## Summary\n\nWhy.\n', comments })).why, /the body at head abcdef1 no longer names finding R1-5/u, 'the residual line removed');
  assert.match(guard(on, trailOf(RENAMED, { body: NAMING, comments })).why, /the body at head abcdef1 no longer names finding R1-5/u, 'the section renamed on the base');
  // The gate reads the body under the trail's policies too, its recheck included.
  const pull = (body) => ({ pull: () => ({ head: { sha: HEAD }, body }) });
  const gated = attendedGate(t, on, { text: r.text, trail: trailOf(RENAMED, { body: NAMING, comments }), over: { ...pull(NAMING), issue: (name, n) => (name === 'acme/notes' && n === 9 ? ISSUE : null) } });
  assert.equal(gated.code, 1, gated.result.why);
  assert.match(gated.result.why, /no longer names finding R1-5/u);
});

test('at merge, a base that moved is read again: decision records that changed void the entry, the same records keep it', async (t) => {
  const r = repo(t, team());
  r.record(received());
  const on = optIn(r, true);
  await standIn(t, r, on, passedTrail(r, [card()]));
  const moved = 'c'.repeat(40);
  const trail = trailOf(r.text, { baseOid: moved, comments: [card(), COMMENT] });
  const changed = { ...FILES, 'docs/product/refunds.md': `${FILES['docs/product/refunds.md']}Or 30.\n` };
  assert.deepEqual(guard(on, trail, { reads: gitReads() }), { allow: true });
  assert.match(guard(on, trail, { reads: gitReads({ at: { [moved]: changed } }) }).why, /decision records changed since the judge read them/u);
});

test('the gate names the residual route only where the writer would record: the wait while the bot is pending, nothing once a brief was issued or another acceptance holds', async (t) => {
  const r = repo(t, team());
  r.record(received());
  const on = optIn(r, true);
  const gate = (trail, over = {}) => attendedGate(t, on, { text: r.text, trail, over: { issue: (name, n) => (name === 'acme/notes' && n === 9 ? ISSUE : null), ...over } }).result.why;
  assert.ok(gate(passedTrail(r)).includes(ROUTE));
  const pending = gate(trailOf(r.text, { comments: [] }));
  assert.ok(!pending.includes(ROUTE), pending);
  assert.ok(pending.includes(`${BOT_WAIT} abcdef1`), pending);
  // Another acceptance the body no longer holds: the writer would refuse.
  r.record((state) => {
    received()(state);
    state.passes['agent:ux'] = { head: HEAD, itemized: true, list: [{ ...ACCEPTED }], open: 0 };
  });
  const other = gate(passedTrail(r), { pull: () => ({ head: { sha: HEAD }, body: 'none' }) });
  assert.ok(!other.includes(ROUTE) && !other.includes(BOT_WAIT), other);
  // A brief issued for the head: a second judge is never offered.
  r.record((state) => {
    received()(state);
    state.residualBriefs = [{ head: HEAD, brief: 'a'.repeat(64), at: '2026-11-18T09:10:00.000Z' }];
  });
  const briefed = gate(passedTrail(r));
  assert.ok(!briefed.includes(ROUTE), briefed);
});

test('the review loop`s round_limit dispatcher and pr-auto-merge take the residual route before the cap question or a stop', () => {
  const flat = (file) => readFileSync(path.join(import.meta.dirname, '../plugins/aidrian/skills', file), 'utf8').replace(/\s+/gu, ' ');
  const plan = flat('pr-review-loop/references/review-plan.md');
  const stop = plan.slice(plan.indexOf('- `round_limit`:'), plan.indexOf('## Out of quota'));
  const residuals = stop.indexOf('on `file-residuals`, read § Full autonomy files the residuals first');
  assert.ok(residuals !== -1, 'the round_limit dispatcher matches the residual route');
  assert.ok(residuals < stop.indexOf('on `file-findings`'), 'before the cap filing it then covers');
  assert.ok(residuals < stop.indexOf('ask the Human that question'), 'before the cap question');
  const section = plan.slice(plan.indexOf('## Full autonomy files the residuals'), plan.indexOf('## At the cap: a judge\'s waiver'));
  assert.match(section, /--verdict-file <that file>/u);
  assert.match(section, /it is `file-findings` next, and § At the cap: full autonomy files the findings follows/u);
  const skill = flat('pr-auto-merge/SKILL.md');
  const step = skill.slice(skill.indexOf('2. Run `aidrian pr auto-merge <n> --check --json`.'), skill.indexOf('`others` lists'));
  assert.match(step, /with one exception, which comes before that stop: its `route`, the one field that says what a run does next\. Never take a step from the words of `why` or `others`\./u);
  assert.match(step, /when a later head fixed a finding the gate says an attest releases, first release it over the pass the gate names, as `[^`]+review-plan\.md` says, then run this step again\./u);
  assert.match(section, /^## Full autonomy files the residuals When a later head fixed a finding the gate says an attest releases, first release it over the pass the gate names, then ask the gate again\./u);
  // A received head whose bot pass is pending waits, asking the bot when needed, then asks the gate again and files.
  assert.match(step, /`route\.kind` is `file-residuals`: .* Follow `\.\.\/pr-review-loop\/references\/review-plan\.md` § Full autonomy files the residuals, once, then run this step again/u);
  assert.match(step, /`route\.kind` is `await-bot`: run `route\.command`, which asks the review bot when no request covers the head and waits for it, then run this step again/u);
});
