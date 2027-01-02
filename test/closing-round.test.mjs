// The closing round (docs/config.md#the-closing-round): under full autonomy, a cap that would stop, or ask the Human, on
// a head no round reviewed grants one more round, one a pull request and source, so a fix pushed past the cap is reviewed.
// The forge is a stand-in, and no test starts a session. The record of the round at the cap is written, not played, so
// a step runs only where the step itself is under test.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { loadConfig } from '../plugins/aidrian/lib/config.mjs';
import { readLog } from '../plugins/aidrian/lib/dispatch-log.mjs';
import { DEFAULT_REVIEWER, runAwaitReview } from '../plugins/aidrian/lib/pr-await-review.mjs';
import { projectAt } from '../plugins/aidrian/lib/project.mjs';
import { extensionSummary, formatExtensions } from '../plugins/aidrian/lib/report-reviews.mjs';
import { runSettle } from '../plugins/aidrian/lib/review-gate.mjs';
import { checkReview, reviewSettings } from '../plugins/aidrian/lib/review/config.mjs';
import * as extension from '../plugins/aidrian/lib/review/extension.mjs';
import { recordOverrule, recordPass } from '../plugins/aidrian/lib/review/run.mjs';
import { emptyState, readLocalState, summaryBody, writeLocalState } from '../plugins/aidrian/lib/review/state.mjs';
import { clean, extend, holdsAll, repo, summaryOf } from './review-run-fixture.mjs';

const { atCap, grantedRounds, revalidate } = extension;
const ALLOW = { autonomy: { full: { allow: true } } };
const ON = { autonomy: { full: { enabled: true } }, unattendedSignoff: 'on' };
const OFF = { autonomy: { full: { enabled: false } } };
const AT = '2026-11-25T08:00:00.000Z';
const URL = 'https://github.com/o/r/pull/7';

// A repository with a booking flow, a cap of one round, and a ceiling of no extra round, whose base branch allows full
// autonomy and whose machine opted in. Its record holds round 1 on `last`, stopped at the ceiling, and `fix` is the push
// after it. The forge serves the base branch's config, as GitHub does, counts those reads, and fails them while `down.on`.
function pastTheCap(t) {
  const baseConfig = {
    version: 1, github: { maxReviewRounds: 1, extraRounds: 'auto', maxExtraRounds: 0 }, ...ALLOW,
    review: { unattendedSignoff: { allow: true }, flows: { booking: { files: ['src/booking/**'], require: ['agent:code-reviewer', 'agent:security-engineer'] } } },
  };
  const r = repo(t, { baseConfig, change: (write) => write('src/booking/a.js', 'export const a = 0;\n') });
  writeFileSync(path.join(r.dir, '.git/info/exclude'), '.aidrian.local.json\n');
  const machine = (value) => writeFileSync(path.join(r.dir, '.aidrian.local.json'), JSON.stringify(value));
  machine(ON);
  const reads = [];
  const down = { on: false };
  const read = (name) => {
    reads.push(name);
    if (down.on) throw new Error('gh: could not connect');
  };
  Object.assign(r.forge, {
    repository: () => (read('repository'), { default_branch: 'main' }),
    contents: (_repo, file) => {
      read('contents');
      if (file !== '.aidrian/config.json') throw Object.assign(new Error('gh: Not Found (HTTP 404)'), { stderr: 'gh: Not Found (HTTP 404)' });
      return { type: 'file', encoding: 'base64', content: Buffer.from(JSON.stringify(baseConfig)).toString('base64') };
    },
  });
  const last = r.git('rev-parse', 'HEAD');
  // The review settings the step that stopped at the cap planned under, as it records them on the outcome.
  const planned = { branch: 'main', ...reviewSettings(checkReview(baseConfig.review, '.aidrian/config.json', [])) };
  const push = (k) => (r.write('src/booking/a.js', `export const a = ${k};\n`), r.commit(`fix ${k}`));
  const fix = push(1);
  const write = (extensions) => writeLocalState(r.project, {
    ...(readLocalState(r.project, 7, 'o/r') ?? emptyState(7, 'o/r')), rounds: [{ head: last, at: AT, final: true, open: 1, findings: [] }], outcome: { status: 'round_limit', head: last, at: AT, settings: planned }, extensions,
  }, { repo: 'o/r' });
  const entry = (more) => ({ source: 'plan', round: 1, head: last, at: AT, mode: 'auto', max: 0, granted_before: 0, status: 'stopped', by: 'ceiling', reasons: ['0 extra rounds granted already'], ...more });
  const entries = () => readLocalState(projectAt(r.dir), 7, 'o/r').extensions ?? [];
  return { ...r, machine, reads, down, last, fix, push, write, entry, entries, step: () => r.step({ exec: clean }) };
}

const closed = (entry) => [entry.source, entry.round, entry.status, entry.by, entry.head];

test('a fix pushed past the cap gets its closing round in the same step, and a judge\'s ruling there finds the review', async (t) => {
  const r = pastTheCap(t);
  r.write([r.entry()]);
  const ruling = { flow: 'booking', invariant: 'unspecified', head: r.fix, reason: 'the caller holds the lock' };
  assert.throws(() => recordOverrule(r.project, { pr: 7, repo: 'o/r', by: 'judge:critic', dryRun: true, ...ruling }), /no review of o\/r#7 ran on/u);
  const closing = await r.step();
  assert.deepEqual([closing.status, closing.head, closing.round, closing.max_rounds], ['dispatch', r.fix, 2, 2]);
  assert.deepEqual(r.entries().map(closed), [['plan', 1, 'granted', 'closing', r.fix]]);
  const at = projectAt(r.dir);
  const { config } = loadConfig(at);
  const rows = readLog(at, config).rows.filter((each) => each.event === 'review_extension');
  assert.deepEqual(rows.map((row) => [row.outcome, row.by, row.round, row.pr]), [['granted', 'closing', 1, 7]]);
  assert.match(summaryOf(r), /- round 1 on `[0-9a-f]{7}`: granted by the closing-round rule: full autonomy grants the one closing round/u);

  // An ordinary round of the whole plan: what it leaves open caps again, with its own cause.
  const violated = JSON.stringify([{ flow: 'booking', invariant: 'unspecified', verdict: 'violated', evidence: 'src/booking/a.js:1', reason: 'it saves with no lock' }]);
  for (const pass of closing.dispatch) {
    recordPass(r.project, { pr: 7, repo: 'o/r', pass: pass.pass, head: r.fix, reviewer: pass.agent, findings: 0, fixed: 0, verdictsText: pass.agent === 'security-engineer' ? violated : holdsAll(pass, 'src/booking/a.js:1') });
  }
  const again = await r.step();
  assert.deepEqual([again.status, again.round, again.max_rounds, again.unreviewed_head, again.cap.reviewed, again.flows[0].disputed], ['round_limit', 2, 2, undefined, r.fix, ['unspecified']]);
  t.mock.method(console, 'log', () => {});
  assert.equal(await runSettle(['7', '--flow', ruling.flow, '--overrule', ruling.invariant, '--reason', ruling.reason, '--head', r.fix, '--judge', 'critic', '--repo', 'o/r'], at, config, { forge: r.forge }), 0);
});

test('a judge\'s stop on a fix no round reviewed grants the closing round; with this machine\'s switch off, a step does not count it', async (t) => {
  const r = pastTheCap(t);
  r.write([r.entry({ status: 'judging', by: null, head: r.fix, unreviewed: { head: r.fix, from: r.last } })]);
  const { out } = await extend(t, { ...r, project: projectAt(r.dir) }, ['--verdict', 'stop', '--reason', 'the fix is large', '--head', r.fix]);
  assert.deepEqual([out.extension.status, out.extension.by, out.next], ['granted', 'closing', 'round 2 is granted: run aidrian pr review 7']);
  assert.deepEqual(r.entries().map((each) => [...closed(each), each.judge.verdict]), [['plan', 1, 'granted', 'closing', r.fix, 'stop']]);

  r.machine(OFF);
  r.reads.length = 0;
  const off = await r.step();
  assert.deepEqual([off.status, off.round, off.max_rounds, off.unreviewed_head, r.reads], ['round_limit', 1, 1, true, []]);
  assert.match(off.raise, /--max-rounds 2 /u);
  assert.equal(r.entries()[0].status, 'stopped');
  assert.match(summaryOf(r), /- fix head `[0-9a-f]{7}`, pushed after round 1 on `[0-9a-f]{7}`, is reviewed by no pass/u, 'the grant that stopped counting hides no unreviewed head');

  // The switch itself: read from the forge once, when first asked, and only where the base branch allows it.
  const here = projectAt(r.dir);
  const made = (committed, localFullAutonomy = 'on') => {
    r.reads.length = 0;
    const closing = extension.closingSwitch({ project: { ...here, localFullAutonomy }, committed, forge: r.forge, repo: 'o/r', url: URL, base: 'main' });
    assert.equal(r.reads.length, 0);
    return [closing(), closing(), r.reads.filter((each) => each === 'repository').length];
  };
  assert.deepEqual(made(ALLOW), [true, true, 1]);
  assert.deepEqual(made({}), [false, false, 0]);
  assert.deepEqual(made(ALLOW, 'off'), [false, false, 0]);
  r.down.on = true;
  assert.deepEqual(made(ALLOW), [false, false, 1], 'a failed read is off');
});

const [B, C, D] = ['b', 'c', 'd'].map((each) => each.repeat(40));
const history = () => ({ rounds: [{ round: 1, head: 'a'.repeat(40), open: 2, findings: null }, { round: 2, head: B, open: 1, findings: null }] });
const forbidden = () => assert.fail('the switch is not read here');
const cap = (state, head, more = {}) => atCap({ state, source: 'plan', round: 2, head, policy: { mode: 'auto', max: 0 }, history, lastReviewed: () => B, pr: 7, repo: 'o/r', closing: () => true, ...more });

test('the closing round: one for the plan and one a review bot, counted beside the ceiling while the switch is on', () => {
  const state = emptyState(7, 'o/r');
  const policy = { mode: 'auto', max: 0 };
  assert.equal(cap(state, B, { closing: forbidden }).status, 'round_limit', 'a head a round reviewed');
  assert.equal(cap(state, C, { policy: { mode: 'off', max: 2 }, closing: forbidden }).extension.status, 'off');
  assert.equal(cap(state, C).status, 'granted');
  assert.equal(cap(state, C).status, 'granted', 'asked again before its round opens, it stands');
  // Off before its round opens, the grant is a stop. With the switch back, a later push gets it on the new head, in the
  // same check or in a later round's, and still only once.
  const stopped = () => {
    const made = emptyState(7, 'o/r');
    cap(made, C);
    assert.equal(cap(made, C, { closing: () => false }).extension.status, 'stopped');
    return made;
  };
  for (const more of [{}, { round: 3, lastReviewed: () => C }]) {
    const made = stopped();
    assert.equal(cap(made, D, more).status, 'granted');
    assert.equal(made.extensions.at(-1).head, D);
    assert.equal(grantedRounds(made, 'plan', policy, null, () => true), 1);
  }
  assert.deepEqual([true, false].map((on) => grantedRounds(state, 'plan', policy, null, () => on)), [1, 0]);
  assert.equal(grantedRounds(state, 'plan', { mode: 'ask', max: 0 }, null, () => true), 1);
  assert.equal(grantedRounds(state, 'plan', { mode: 'off', max: 2 }, null, forbidden), 0);
  const next = cap(state, D, { round: 3, lastReviewed: () => C });
  assert.deepEqual([next.status, next.unreviewed_head], ['round_limit', true], 'one for the plan\'s rounds, whatever head it names');
  assert.match(next.raise, /--max-rounds 3 /u, 'the raise takes the closing round off');
  for (const reviewer of ['one[bot]', 'two[bot]']) {
    assert.equal(cap(state, C, { source: 'bot', reviewer }).status, 'granted', reviewer);
    assert.equal(cap(state, C, { source: 'bot', reviewer, closing: () => false }).extension.status, 'stopped', reviewer);
    assert.equal(cap(state, C, { source: 'bot', reviewer }).status, 'granted', reviewer);
    assert.equal(cap(state, D, { source: 'bot', reviewer, round: 3, lastReviewed: () => C }).status, 'round_limit', reviewer);
  }
});

test('a closing round that did not open is logged as a stop, and a later bot check takes its unreviewed-head line away', () => {
  const state = emptyState(7, 'o/r');
  const rows = [];
  const bot = (head, more) => cap(state, head, { source: 'bot', reviewer: 'one[bot]', log: (row) => rows.push({ ...row, event: 'review_extension', ts: AT, repo: 'o/r', pr: 7 }), ...more });
  bot(C);
  bot(C, { closing: () => false });
  assert.deepEqual(rows.map((row) => [row.outcome, row.by]).slice(-2), [['granted', 'closing'], ['stopped', 'closing']]);
  const counts = extensionSummary(rows);
  assert.deepEqual([counts.granted, counts.stopped_by_closing], [0, 1]);
  assert.match(formatExtensions(counts), /; 1 closing round not opened, 0 stopped by the judge/u);
  const unseen = () => summaryBody(state, null, 'round_limit').match(/- fix head `([0-9a-f]{7})`/gu) ?? [];
  assert.deepEqual(unseen(), ['- fix head `ccccccc`']);
  // The Human raised the cap, and the bot reviewed the fix.
  bot(C, { round: 3, lastReviewed: () => C, closing: () => false });
  assert.deepEqual(unseen(), []);
});

test('with the switch off, the cap on a fix no round reviewed is the one it was', () => {
  const now = () => AT;
  const plain = cap(emptyState(7, 'o/r'), C, { closing: undefined, now });
  assert.deepEqual([plain.status, plain.unreviewed_head, plain.extension.by], ['round_limit', true, 'ceiling']);
  assert.equal(JSON.stringify(cap(emptyState(7, 'o/r'), C, { closing: () => false, now })), JSON.stringify(plain));
});

test('a check waiting for its judge goes first, one waiting for the Human does not, and the Human\'s deny stands', () => {
  const policy = { mode: 'ask', max: 2 };
  const state = emptyState(7, 'o/r');
  assert.equal(cap(state, C, { policy, closing: forbidden }).status, 'extension_check');
  const [entry] = state.extensions;
  Object.assign(entry, { status: 'denied', by: 'human', human: { answer: 'deny' } });
  assert.equal(cap(state, C, { policy, closing: forbidden }).status, 'round_limit');
  assert.equal(cap(state, D, { policy, closing: forbidden }).status, 'round_limit', 'a push after the deny');
  Object.assign(entry, { status: 'asking', by: 'judge', head: C, unreviewed: { head: C, from: B } });
  delete entry.human;
  assert.equal(cap(state, C, { policy, closing: () => false }).status, 'extension_ask');
  assert.equal(cap(state, C, { policy }).status, 'granted');
  // A push before the round opens moves the grant, still the one round.
  const moved = revalidate({ state, source: 'plan', round: 2, head: D, history: () => assert.fail('no signal decided it, so none is read') });
  assert.deepEqual([closed(moved), moved.unreviewed], [['plan', 2, 'granted', 'closing', D], { head: D, from: B }]);
  assert.equal(state.extensions.length, 1);
});

test('await-review at the bot\'s cap asks the bot about a fix it never reviewed in the same run, and keeps one summary when the head moves in it', async (t) => {
  const r = pastTheCap(t);
  const log = t.mock.method(console, 'log', () => {});
  const reviews = [{ id: 1, user: { login: DEFAULT_REVIEWER }, submitted_at: '2026-11-25T08:01:00Z', commit_id: r.last, state: 'COMMENTED' }];
  Object.assign(r.forge, {
    // The head moves once the grant is on the pull request, so the run saves the record twice.
    pull: () => ({ author_association: 'MEMBER', html_url: URL, title: 't', body: 'b', base: { ref: 'main', repo: { fork: false } }, head: { sha: r.comments.length ? D : r.fix, ref: 'feat', repo: { full_name: 'o/r' } } }),
    commit: () => ({ commit: { committer: { date: AT } } }),
    reviews: () => reviews,
    conversationComments: () => [...r.comments],
    reactions: () => [],
    postComment: (_repo, _n, body) => (r.comments.push({ id: r.comments.length + 1, body, author_association: 'MEMBER', user: { login: 'someone' }, created_at: '2026-11-25T08:02:00Z' }), r.comments.at(-1)),
    editComment: (_repo, id, body) => Object.assign(r.comments.find((each) => each.id === id), { body }),
  });
  const at = projectAt(r.dir);
  await runAwaitReview(['7', '--request', '--timeout-sec', '0'], loadConfig(at).config, at, { forge: r.forge, git: { pushedHead: () => null, behind: () => false }, env: {}, now: () => Date.parse('2026-11-25T09:00:00Z'), sleep: async () => {} });
  const out = JSON.parse(log.mock.calls.at(-1).arguments[0]);
  assert.deepEqual([out.status, out.requested, out.requested_head], ['timed_out', true, D]);
  assert.equal(r.comments.filter((each) => each.body.startsWith('@codex review')).length, 1);
  assert.deepEqual(r.entries().map((each) => [...closed(each), each.reviewer]), [['bot', 1, 'granted', 'closing', D, DEFAULT_REVIEWER]]);
  assert.equal(r.comments.length, 2, 'the request and one summary');
});
