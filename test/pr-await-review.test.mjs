import '../scripts/test-state.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  localGit,
  parseArgs,
  latestTrigger,
  latestBotSignal,
  isStale,
  acknowledgedAt,
  acknowledgement,
  acknowledgedForHead,
  requestCommentBody,
  triggerHeadSha,
  postedTriggerInstant,
  flooredInstant,
  awaitReview,
  isQuotaNotice,
  isFailureNotice,
  isReviewSummaryCard,
  REVIEW_SUMMARY_CARD_MARKER,
  exitCodeFor,
  DEFAULT_REVIEWER,
  REQUEST_COMMENT,
  REQUEST_INSTRUCTIONS,
  codexRounds,
  recordedMaxRounds,
  roundCapProblem,
  ROUNDS_OVERRIDE,
  runAwaitReview,
  latestTriggerHead,
  reviewedCommit,
  isCleanReceipt,
  cardState,
  lastBotRoundOpen,
} from '../plugins/aidrian/lib/pr-await-review.mjs';
import { loadConfig } from '../plugins/aidrian/lib/config.mjs';
import { ownComment } from '../plugins/aidrian/lib/forges/index.mjs';
import { appendRow } from '../plugins/aidrian/lib/jsonl.mjs';
import { inboxPath, lessons } from '../plugins/aidrian/lib/lesson-inbox.mjs';
import { projectAt } from '../plugins/aidrian/lib/project.mjs';

const BOT = { login: DEFAULT_REVIEWER };
const T = (m) => `2026-08-23T07:${String(m).padStart(2, '0')}:00Z`;
// The bot's clean receipt of commit `sha`, posted at minute `m`: the answer of a clean pass, which its 👍 follows.
const receiptAt = (sha, m, id = 70) => ({ id, user: BOT, created_at: T(m), body: `<!-- codex-review-receipt:v1 -->\n\nCodex Review: Didn't find any major issues. Breezy!\n\n**Reviewed commit:** \`${sha.slice(0, 10)}\`` });
const B40 = 'b'.repeat(40);
const C40 = 'c'.repeat(40);

test('parseArgs: defaults, URL form, #n form, and strict flag parsing', () => {
  const d = parseArgs([]);
  assert.equal(d.reviewer, DEFAULT_REVIEWER);
  assert.equal(d.timeoutSec, 840);
  assert.equal(d.intervalSec, 60);
  assert.equal(d.request, false);
  assert.equal(d.maxRounds, 3, 'the config.json github.maxReviewRounds default');
  assert.equal(parseArgs(['--max-rounds', '15']).maxRounds, 15);
  assert.throws(() => parseArgs(['--max-rounds', '0']), /max-rounds/);
  assert.throws(() => parseArgs(['--max-rounds', '2.5']), /max-rounds/);
  const u = parseArgs(['https://github.com/acme/notes/pull/5206', '--request']);
  assert.deepEqual([u.repo, u.pr, u.request], ['acme/notes', '5206', true]);
  assert.equal(parseArgs(['#12']).pr, '12');
  assert.throws(() => parseArgs(['--bogus']), /unknown argument/);
  assert.throws(() => parseArgs(['--interval-sec', '1']), /interval-sec/);
});

test('latestTrigger: only @codex review comments trigger — opening or marking ready triggers nothing', () => {
  assert.equal(latestTrigger({ pr: { draft: true, created_at: T(0) }, timeline: [], issueComments: [] }), null);
  // A PR opened for review used to be a trigger; with auto-review disabled it produces no review.
  assert.equal(latestTrigger({ pr: { draft: false, created_at: T(0) }, timeline: [], issueComments: [] }), null);
  // ready_for_review likewise triggers nothing — and must NOT mask an earlier comment-triggered review.
  assert.equal(
    latestTrigger({ pr: { draft: false, created_at: T(0) }, timeline: [{ event: 'ready_for_review', created_at: T(5) }], issueComments: [] }),
    null,
  );
  assert.equal(
    latestTrigger({
      pr: { draft: false, created_at: T(0) },
      timeline: [{ event: 'ready_for_review', created_at: T(11) }],
      issueComments: [{ body: 'Please @Codex review this again', created_at: T(9) }],
    }),
    T(9),
  );
  // The newest of several comment triggers wins.
  assert.equal(
    latestTrigger({
      pr: { draft: true, created_at: T(0) },
      timeline: [],
      issueComments: [
        { body: '@codex review', created_at: T(3) },
        { body: '@codex review', created_at: T(7) },
      ],
    }),
    T(7),
  );
});

test('latestBotSignal: review beats older thumbs-up, counts its line comments, ignores signals before `since` and other users', () => {
  const reviews = [
    { id: 1, user: BOT, submitted_at: T(2), commit_id: 'aaa', state: 'COMMENTED' },
    { id: 2, user: BOT, submitted_at: T(8), commit_id: 'bbb', state: 'COMMENTED' },
    { id: 3, user: { login: 'someone' }, submitted_at: T(9), commit_id: 'bbb', state: 'COMMENTED' },
  ];
  // A reply in a thread is no finding: only the review's top-level comments count.
  const reviewComments = [{ pull_request_review_id: 2 }, { pull_request_review_id: 2 }, { pull_request_review_id: 2, in_reply_to_id: 9 }, { pull_request_review_id: 3 }];
  const reactions = [{ user: BOT, content: '+1', created_at: T(7) }];
  const s = latestBotSignal({ reviews, reviewComments, reactions, reviewer: DEFAULT_REVIEWER, since: T(5) });
  assert.deepEqual(s, { kind: 'review', at: T(8), review_id: 2, commit_id: 'bbb', state: 'COMMENTED', line_comments: 2 });
  assert.equal(latestBotSignal({ reviews, reviewComments, reactions, reviewer: DEFAULT_REVIEWER, since: T(10) }), null);
});

test('latestBotSignal: a bot-authored issue comment is a completed signal (draft PRs get task-summary comments, not reviews)', () => {
  // Observed on a draft: @codex review on a draft produced an issue
  // comment 30 minutes later; the review-only model timed out past it.
  const base = { reviews: [], reviewComments: [], reactions: [], reviewer: DEFAULT_REVIEWER };
  const botComment = { id: 77, user: BOT, created_at: T(6), body: '### Summary …' };
  const ourRequest = { id: 76, user: { login: 'someone' }, created_at: T(5), body: '@codex review' };
  const s = latestBotSignal({ ...base, issueComments: [ourRequest, botComment], since: T(5) });
  assert.deepEqual(s, { kind: 'comment', at: T(6), review_id: null, commit_id: null, state: null, line_comments: 0, comment_id: 77 });
  // The requester's own comment is not a bot signal.
  assert.equal(latestBotSignal({ ...base, issueComments: [ourRequest], since: T(4) }), null);
  // A formal review newer than the comment still wins.
  const withReview = latestBotSignal({
    ...base,
    reviews: [{ id: 9, user: BOT, submitted_at: T(8), commit_id: 'bbb', state: 'COMMENTED' }],
    issueComments: [botComment],
    since: T(5),
  });
  assert.equal(withReview.kind, 'review');
  // Comment staleness follows the thumbs-up rule: older than head's committer date = stale.
  assert.equal(isStale({ kind: 'comment', at: T(6) }, 'bbb', T(7)), true);
  assert.equal(isStale({ kind: 'comment', at: T(8) }, 'bbb', T(7)), false);
});

test('latestBotSignal: with no trigger, a Codex task summary is not a review of the head', () => {
  // Observed on a real PR: no "@codex review" existed, and the bot posted the summary of a separate task after the
  // push, linking blobs at the old head. It was read as covering the head, and the real review was never requested.
  const base = { reviews: [], reviewComments: [], reactions: [], reviewer: DEFAULT_REVIEWER, since: null };
  const taskSummary = {
    id: 80,
    user: BOT,
    created_at: T(6),
    body: '### Summary\n- Fixed the thing\n\nCommitted the changes as `73bd9e7e`.\n\n[View task →](https://chatgpt.com/codex/tasks/x)',
  };
  assert.equal(latestBotSignal({ ...base, issueComments: [taskSummary] }), null);
  // A comment that names the commit it reviewed still counts without a trigger.
  const reviewed = { ...taskSummary, id: 81, body: '**Reviewed commit:** `bbbbbbbbbb`\n\nNo issues.' };
  assert.equal(latestBotSignal({ ...base, issueComments: [reviewed] }).commit_id, 'bbbbbbbbbb');
  // So does the quota notice, which the caller must see to stop waiting.
  const quota = { ...taskSummary, id: 82, body: 'You have reached your Codex usage limits.' };
  assert.equal(latestBotSignal({ ...base, issueComments: [quota] }).kind, 'quota_exhausted');
});

test('latestBotSignal: a 👍 is never a signal; the receipt it follows is the clean answer', () => {
  const base = { reviews: [], reviewComments: [], reactions: [{ user: BOT, content: '+1', created_at: T(6) }], reviewer: DEFAULT_REVIEWER };
  assert.equal(latestBotSignal({ ...base, since: T(5) }), null, 'a 👍 alone after a trigger');
  assert.equal(latestBotSignal({ ...base, since: null }), null, 'a 👍 alone with no trigger');
  const s = latestBotSignal({ ...base, since: T(5), issueComments: [receiptAt(B40, 6)] });
  assert.deepEqual([s.kind, s.clean, s.commit_id, s.line_comments], ['comment', true, B40.slice(0, 10), 0]);
  assert.equal(isStale(s, B40, T(9)), false, 'the receipt names the head');
  assert.equal(isStale(s, C40, T(1)), true, 'the receipt names another commit');
});

test('acknowledgedAt: a 👀 reaction is in-progress, not a completed signal', () => {
  const reactions = [{ user: BOT, content: 'eyes', created_at: T(6) }];
  assert.equal(acknowledgedAt({ reactions, reviewer: DEFAULT_REVIEWER, since: T(5) }), T(6));
  assert.equal(acknowledgedAt({ reactions, reviewer: DEFAULT_REVIEWER, since: T(7) }), null);
  assert.equal(latestBotSignal({ reviews: [], reviewComments: [], reactions, reviewer: DEFAULT_REVIEWER, since: T(5) }), null);
});

test('acknowledgedAt: 👀 on the trigger comment counts', () => {
  const issueComments = [{ user: { login: 'someone' }, body: '@codex review', created_at: T(6), reactions: { eyes: 1 } }];
  assert.equal(acknowledgedAt({ reactions: [], issueComments, reviewer: DEFAULT_REVIEWER, since: T(5) }), T(6));
  assert.equal(
    acknowledgedAt({ reactions: [], issueComments: [{ ...issueComments[0], reactions: { eyes: 0 } }], reviewer: DEFAULT_REVIEWER, since: T(5) }),
    null,
  );
});

test('awaitReview --request: an acknowledged 👀 trigger is not re-requested', async () => {
  const ackedTrigger = { user: { login: 'someone' }, body: '@codex review', created_at: T(5), reactions: { eyes: 1 } };
  const forge = fakeForge([{ issueComments: [ackedTrigger] }], { head: 'bbb' });
  const c = clock();
  const r = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: true, timeoutSec: 120, intervalSec: 60 }, { forge, ...c });
  assert.equal(r.status, 'timed_out');
  assert.equal(r.acknowledged_at, T(5));
  assert.equal(forge.posts.length, 0, 'no second @codex review while the bot is mid-review');
});

test('requestCommentBody / triggerHeadSha: the trigger records its head without changing what the bot reads', () => {
  const body = requestCommentBody('ccc');
  assert.ok(body.startsWith(REQUEST_COMMENT), 'the body still OPENS with the exact trigger phrase');
  assert.equal(triggerHeadSha(body), 'ccc');
  // A human-typed trigger, and one from before the marker existed, name nothing.
  assert.equal(triggerHeadSha(REQUEST_COMMENT), null);
  assert.equal(triggerHeadSha(undefined), null);
  // An unreadable head produces no marker rather than one naming nothing.
  assert.equal(requestCommentBody(null), `${REQUEST_COMMENT}\n\n${REQUEST_INSTRUCTIONS}`);
  // The review instructions ride in the same comment, right after the trigger phrase.
  assert.ok(body.startsWith(`${REQUEST_COMMENT}\n\n${REQUEST_INSTRUCTIONS}\n\n`));
  assert.ok(!REQUEST_INSTRUCTIONS.toLowerCase().includes(REQUEST_COMMENT), 'the instructions never repeat the trigger phrase');
  // The marker is invisible to the trigger matcher and to isReviewSummaryCard,
  // so a request carrying it is still found as the trigger it is.
  assert.equal(latestTrigger({ pr: {}, timeline: [], issueComments: [{ body, created_at: T(5) }] }), T(5));
  assert.equal(isReviewSummaryCard(body), false);
});

test('acknowledgement: the record carries the head its trigger named, or null when nothing names one', () => {
  const bound = { user: { login: 'someone' }, body: requestCommentBody('ccc'), created_at: T(6), reactions: { eyes: 1 } };
  assert.deepEqual(
    acknowledgement({ reactions: [], issueComments: [bound], reviewer: DEFAULT_REVIEWER, since: T(5) }),
    { at: T(6), headSha: 'ccc' },
  );
  // A human-typed trigger names no head.
  assert.deepEqual(
    acknowledgement({ reactions: [], issueComments: [{ ...bound, body: REQUEST_COMMENT }], reviewer: DEFAULT_REVIEWER, since: T(5) }),
    { at: T(6), headSha: null },
  );
  // A PR-level 👀 hangs off no comment, so it names no head either.
  assert.deepEqual(
    acknowledgement({ reactions: [{ user: BOT, content: 'eyes', created_at: T(6) }], issueComments: [], reviewer: DEFAULT_REVIEWER, since: T(5) }),
    { at: T(6), headSha: null },
  );
  assert.equal(acknowledgement({ reactions: [], issueComments: [], reviewer: DEFAULT_REVIEWER, since: T(5) }), null);
});

test('acknowledgedForHead: a SHA-bound trigger covers exactly its head; one naming none falls back to the committer date', () => {
  assert.equal(acknowledgedForHead(null, 'ccc', T(1)), false);
  // Bound to the head it named — covered whatever the dates say. The committer
  // date here is NEWER than the acknowledgement, which the date proxy alone
  // would have called stale.
  assert.equal(acknowledgedForHead({ at: T(5), headSha: 'ccc' }, 'ccc', T(9)), true);
  // Bound to another head — not covered, even though that head was COMMITTED
  // before the acknowledgement (committed locally, gates run, pushed after:
  // the flow this repo actually uses).
  assert.equal(acknowledgedForHead({ at: T(5), headSha: 'bbb' }, 'ccc', T(3)), false);
  // Legacy trigger with no SHA: the committer date is the only clock it has.
  assert.equal(acknowledgedForHead({ at: T(5), headSha: null }, 'ccc', T(1)), true);
  assert.equal(acknowledgedForHead({ at: T(5), headSha: null }, 'ccc', T(9)), false);
  // Unknown head date, and an unreadable head SHA, both fail open — same
  // direction as isStale, so a PR whose head could not be read keeps its answer.
  assert.equal(acknowledgedForHead({ at: T(5), headSha: null }, 'ccc', null), true);
  assert.equal(acknowledgedForHead({ at: T(5), headSha: 'bbb' }, null, T(1)), true);
});

test('awaitReview --request: an acknowledgement for head A does not cover head B, which was committed BEFORE it but pushed after', async () => {
  // The finding this binding exists for. B is committed at T(3), gates run, and
  // B is pushed only after the bot acknowledged A's trigger at T(5). B's
  // committer date therefore PRECEDES the acknowledgement, so the date proxy
  // called the 👀 for A a cover for B: no trigger was ever posted for B and the
  // wait could not end in a review. The trigger names 'bbb', so it covers
  // 'bbb' and nothing else.
  const triggerForA = { user: { login: 'someone' }, body: requestCommentBody('bbb'), created_at: T(5), reactions: { eyes: 1 } };
  const forge = fakeForge(
    [{ issueComments: [triggerForA] }, { head: 'ccc', headCommittedAt: T(3), issueComments: [triggerForA] }],
    { head: 'bbb', headCommittedAt: T(1) },
  );
  const c = clock();
  const sleep = async (s) => { await c.sleep(s); forge.advance(); };
  const r = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: true, timeoutSec: 120, intervalSec: 60 }, { forge, now: c.now, sleep });
  assert.equal(r.status, 'timed_out');
  assert.equal(r.head_sha, 'ccc');
  assert.equal(r.requested, true);
  assert.equal(forge.posts.length, 1, 'the head the bot never saw gets its own @codex review');
  assert.equal(forge.posts[0].fields.body, requestCommentBody('ccc'), 'and that request names the head it was made for');
  assert.equal(r.retry_recommended, false, 'no acknowledgement covers ccc, so a re-run without --request cannot help');
});

test('awaitReview --request: an acknowledged trigger naming the CURRENT head suppresses a second request', async () => {
  // The other direction: the head's committer date is newer than the
  // acknowledgement, which the date proxy alone calls stale — but the trigger
  // names this exact SHA, so the review in flight is this head's.
  const triggerForB = { user: { login: 'someone' }, body: requestCommentBody('ccc'), created_at: T(5), reactions: { eyes: 1 } };
  const forge = fakeForge([{ issueComments: [triggerForB] }], { head: 'ccc', headCommittedAt: T(9) });
  const r = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: true, timeoutSec: 120, intervalSec: 60 }, { forge, ...clock() });
  assert.equal(r.status, 'timed_out');
  assert.equal(forge.posts.length, 0, 'the bot is mid-review on this exact head; a second ask costs a run and buys nothing');
  assert.equal(r.retry_recommended, true, 'a review for ccc is in flight, so one re-run WITHOUT --request is worth its wait');
});

test('awaitReview --request: a legacy trigger naming no head still re-requests when it predates the head commit', async () => {
  // A human-typed trigger for head bbb, acknowledged, then ccc landed mid-wait.
  // Nothing names a SHA here, so the committer-date fallback decides — and it
  // does decide correctly whenever the push is what moved the head last.
  // Codex never reviews a later push on its own, so leaving the 👀 in force
  // meant no request ever covered ccc and the wait could not end in a review.
  const acked = { user: { login: 'someone' }, body: '@codex review', created_at: T(5), reactions: { eyes: 1 } };
  const forge = fakeForge(
    [{ issueComments: [acked] }, { head: 'ccc', headCommittedAt: T(9), issueComments: [acked] }],
    { head: 'bbb', headCommittedAt: T(1) },
  );
  const c = clock();
  const sleep = async (s) => { await c.sleep(s); forge.advance(); };
  const r = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: true, timeoutSec: 120, intervalSec: 60 }, { forge, now: c.now, sleep });
  assert.equal(r.status, 'timed_out');
  assert.equal(r.head_sha, 'ccc');
  assert.equal(r.requested, true);
  assert.equal(forge.posts.length, 1, 'the new head gets its own @codex review');
  assert.equal(triggerHeadSha(forge.posts[0].fields.body), 'ccc', 'and the replacement request is SHA-bound from here on');
});

test('postedTriggerInstant / flooredInstant: the created comment decides the boundary, with a floored pre-POST fallback', () => {
  assert.equal(postedTriggerInstant({ created_at: T(10) }), T(10));
  // A response that carries no usable timestamp yields null, so the caller falls back.
  assert.equal(postedTriggerInstant({}), null);
  assert.equal(postedTriggerInstant(null), null);
  assert.equal(postedTriggerInstant({ created_at: 'not a date' }), null);
  assert.equal(postedTriggerInstant({ created_at: 42 }), null);
  // GitHub truncates created_at DOWN to the second, so the fallback floors too.
  assert.equal(flooredInstant(Date.parse(T(10)) + 412), '2026-08-23T07:10:00.000Z');
  assert.equal(flooredInstant(Date.parse(T(10)) + 999), '2026-08-23T07:10:00.000Z');
});

/**
 * A fake forge for the POST seam that `fakeForge` does not model: it actually
 * CREATES the comment, stamping `created_at` truncated to the whole second the
 * way GitHub does, returns the created object, and carries the bot's 👀 on it
 * by the next read. The POST also burns `postMs` of wall clock, so a test can
 * tell a pre-POST boundary from a post-POST one.
 */
const fakeRequestForge = (c, { head = 'ccc', headCommittedAt = T(1), createdAt, postMs = 0, echoCreatedAt = true } = {}) => {
  const issueComments = [];
  const posts = [];
  return {
    posts,
    repo: () => 'acme/notes',
    change: () => ({ number: 42 }),
    postComment: (repo, n, body) => {
      posts.push({ p: `repos/${repo}/issues/${n}/comments`, fields: { body } });
      c.advance(postMs);
      const created = { id: 1, user: { login: 'someone' }, body, created_at: createdAt, reactions: { eyes: 1 } };
      issueComments.push(created);
      return echoCreatedAt ? created : {};
    },
    pull: (_repo, n) => (onPr42(n), { draft: true, created_at: T(0), head: { sha: head } }),
    commit: () => ({ commit: { committer: { date: headCommittedAt } } }),
    conversationComments: () => [...issueComments],
    reviews: () => [],
    reviewComments: () => [],
    reactions: () => [],
  };
};

/** `clock()` plus a sub-second nudge, so the POST can consume wall time. */
const skewedClock = (startMs) => {
  let t = startMs;
  return { now: () => t, sleep: async (s) => { t += s * 1000; }, advance: (delta) => { t += delta; } };
};

test('awaitReview --request: the wait is anchored to the posted comment\'s server created_at, not the local clock after the POST', async () => {
  // GitHub stamps created_at truncated to the whole second and only then sends
  // the response back, so a clock read AFTER the POST is always later than the
  // timestamp the comment reports. Dating `since` from it excluded this run's
  // OWN trigger from the acknowledgement window (`created_at >= since`): the
  // bot's 👀 on the comment just posted went unseen, `acknowledged_at` reported
  // null, and an acknowledged timeout claimed retry_recommended: false while
  // the review was still running — so the review loop moved on.
  const c = skewedClock(Date.parse(T(10)) + 412);
  const forge = fakeRequestForge(c, { createdAt: T(10) });
  const r = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: true, timeoutSec: 120, intervalSec: 60 }, { forge, now: c.now, sleep: c.sleep });
  assert.equal(forge.posts.length, 1, 'one trigger, for this head');
  // The exact server string, which the floored fallback would render as
  // '…07:10:00.000Z' — so this pins the response path, not just the instant.
  assert.equal(r.trigger_at, T(10));
  assert.equal(r.acknowledged_at, T(10), 'the run\'s own trigger is inside its own window');
  assert.equal(r.status, 'timed_out');
  assert.equal(r.retry_recommended, true, 'the bot is mid-review on this head; one re-run WITHOUT --request is worth its wait');
});

test('awaitReview --request: a POST response with no usable created_at falls back to the PRE-post boundary', async () => {
  // 900 ms of POST separates the two candidate local instants: pre-POST floors
  // to 07:10:00, post-POST to 07:10:01. Only the pre-POST one still covers a
  // comment GitHub stamped 07:10:00Z.
  const c = skewedClock(Date.parse(T(10)) + 412);
  const forge = fakeRequestForge(c, { createdAt: T(10), postMs: 900, echoCreatedAt: false });
  const r = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: true, timeoutSec: 120, intervalSec: 60 }, { forge, now: c.now, sleep: c.sleep });
  assert.equal(forge.posts.length, 1);
  assert.equal(r.trigger_at, '2026-08-23T07:10:00.000Z', 'pre-POST, floored to GitHub\'s own second granularity');
  assert.equal(r.acknowledged_at, T(10), 'so the trigger and its 👀 are still recognized');
  assert.equal(r.status, 'timed_out');
  assert.equal(r.retry_recommended, true);
});

test('awaitReview: a timeout whose acknowledgement predates head is NOT retry-recommended', async () => {
  // Retrying without --request can only wait again: the 👀 answers a head the
  // bot has already been past, and no request covers the current one.
  const acked = { user: { login: 'someone' }, body: '@codex review', created_at: T(5), reactions: { eyes: 1 } };
  const forge = fakeForge([{ issueComments: [acked] }], { head: 'ccc', headCommittedAt: T(9) });
  const r = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: false, timeoutSec: 120, intervalSec: 60 }, { forge, ...clock() });
  assert.equal(r.status, 'timed_out');
  assert.equal(r.acknowledged_at, T(5), 'the acknowledgement is still reported verbatim');
  assert.equal(r.retry_recommended, false);

  // Same shape, acknowledgement newer than the head commit: still worth one
  // re-run, because the review it acknowledged is the current head's.
  const fresh = { user: { login: 'someone' }, body: '@codex review', created_at: T(11), reactions: { eyes: 1 } };
  const forge2 = fakeForge([{ issueComments: [fresh] }], { head: 'ccc', headCommittedAt: T(9) });
  const r2 = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: false, timeoutSec: 120, intervalSec: 60 }, { forge: forge2, ...clock() });
  assert.equal(r2.status, 'timed_out');
  assert.equal(r2.retry_recommended, true);
});

test('awaitReview --request: an UNacknowledged trigger still gets one request', async () => {
  const forge = fakeForge([{ issueComments: [{ user: { login: 'someone' }, body: '@codex review', created_at: T(5), reactions: { eyes: 0 } }] }], { head: 'bbb' });
  const c = clock();
  const r = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: true, timeoutSec: 120, intervalSec: 60 }, { forge, ...c });
  assert.equal(r.requested, true);
  assert.equal(forge.posts.length, 1);
});

test('isStale: a review of an older commit than head is stale', () => {
  assert.equal(isStale({ kind: 'review', commit_id: 'aaa' }, 'bbb'), true);
  assert.equal(isStale({ kind: 'review', commit_id: 'bbb' }, 'bbb'), false);
  assert.equal(isStale(null, 'bbb'), false);
});

// The fakes answer for pull request 42 alone, as GitHub would 404 any other.
const onPr42 = (n) => {
  if (String(n) !== '42') throw new Error(`unexpected pull request ${n}`);
};

/** Fake forge: a scripted sequence of snapshots, plus a record of POSTs. */
const fakeForge = (frames, { head = 'bbb', draft = false, created = T(0), headCommittedAt = T(1), viewer = () => 'session-bot' } = {}) => {
  let tick = 0;
  const posts = [];
  const frame = () => frames[Math.min(tick, frames.length - 1)];
  return {
    posts,
    advance: () => { tick += 1; },
    repo: () => 'acme/notes',
    viewer,
    change: () => ({ number: 42 }),
    postComment: (repo, n, body) => { posts.push({ p: `repos/${repo}/issues/${n}/comments`, fields: { body } }); return {}; },
    pull: (_repo, n) => (onPr42(n), { draft, created_at: created, head: { sha: frame().head ?? head, ref: 'feat', repo: { full_name: 'acme/notes' } } }),
    commit: () => ({ commit: { committer: { date: frame().headCommittedAt ?? headCommittedAt } } }),
    reviews: (_repo, n) => (onPr42(n), frame().reviews ?? []),
    reviewComments: (_repo, n) => (onPr42(n), frame().reviewComments ?? []),
    conversationComments: (_repo, n) => (onPr42(n), frame().issueComments ?? []),
    reactions: (_repo, n) => (onPr42(n), frame().reactions ?? []),
  };
};

const clock = () => {
  let t = Date.parse(T(10));
  return { now: () => t, sleep: async (s) => { t += s * 1000; } };
};

test('awaitReview: a review of the head before the push never answers for it while GitHub lags', async () => {
  // GitHub still reports aaa, which the bot reviewed, for a poll after the push of ccc.
  const review = { id: 1, user: BOT, submitted_at: T(6), commit_id: 'aaa', state: 'COMMENTED' };
  const git = { pushedHead: (repo, ref) => (repo === 'acme/notes' && ref === 'feat' ? 'ccc' : null), behind: (a, b) => a === 'aaa' && b === 'ccc' };
  const forge = fakeForge([{ head: 'aaa', reviews: [review] }, { head: 'ccc', reviews: [review] }]);
  const c = clock();
  const sleep = async (sec) => { await c.sleep(sec); forge.advance(); };
  const r = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: true, timeoutSec: 120, intervalSec: 60 }, { forge, git, now: c.now, sleep });
  assert.equal(r.status, 'timed_out', 'the review of aaa is not already_present');
  assert.equal(forge.posts.length, 1, 'one request, for the pushed head only');
  assert.match(forge.posts[0].fields.body, /head=ccc/);
  assert.equal(r.pushed_head, 'ccc');
  assert.equal(r.head_lag, undefined);

  const stuck = fakeForge([{ head: 'aaa', reviews: [review] }]);
  const r2 = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: true, timeoutSec: 60, intervalSec: 60 }, { forge: stuck, git, ...clock() });
  assert.equal(r2.status, 'timed_out');
  assert.equal(r2.head_lag, true);
  assert.equal(stuck.posts.length, 0, 'nothing is posted for a head GitHub has not caught up to');

  // A head past the push, or one git does not know (a collaborator's push), or --head naming GitHub's head, is no lag.
  const ahead = { pushedHead: () => 'ccc', behind: () => false };
  const r3 = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: false, timeoutSec: 0, intervalSec: 60 }, { forge: fakeForge([{ head: 'aaa', reviews: [review] }]), git: ahead, ...clock() });
  assert.equal(r3.status, 'already_present');
  const r4 = await awaitReview({ pr: '42', repo: null, head: 'aaa', reviewer: DEFAULT_REVIEWER, request: false, timeoutSec: 0, intervalSec: 60 }, { forge: fakeForge([{ head: 'aaa', reviews: [review] }]), git, ...clock() });
  assert.equal(r4.status, 'already_present');
  assert.throws(() => parseArgs(['42', '--head', 'main']), /--head must be a commit SHA/);
});

test('awaitReview: the final sleep is clamped to the remaining budget, never a full interval past it', async () => {
  // Timeout 100 s, interval 60 s: the loop sleeps 60, then 40 — not 60 + 60,
  // which with the snapshot's API calls is what overran the shell cap.
  const forge = fakeForge([{}]);
  const c = clock();
  const sleeps = [];
  const sleep = async (sec) => { sleeps.push(sec); await c.sleep(sec); };
  const r = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: false, timeoutSec: 100, intervalSec: 60 }, { forge, now: c.now, sleep });
  assert.equal(r.status, 'timed_out');
  assert.deepEqual(sleeps, [60, 40]);
  assert.equal(r.waited_sec, 100);
});

test('awaitReview: an answer from before the review record last started over answers nothing, so the wait asks again (#257)', async () => {
  const forge = fakeForge([{ reviews: [{ id: 1, user: BOT, submitted_at: T(6), commit_id: 'bbb', state: 'COMMENTED' }], reviewComments: [{ pull_request_review_id: 1 }] }]);
  const r = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: true, timeoutSec: 0, intervalSec: 60, notBefore: T(8) }, { forge, ...clock() });
  assert.notEqual(r.status, 'already_present', 'the review of the head from before the start over');
  assert.equal(forge.posts.length, 1, 'a request for the new review');
  assert.match(forge.posts[0].fields.body, /head=bbb/u);
});

test('awaitReview: review already on the PR → already_present, exit-0 shape, no POST', async () => {
  const forge = fakeForge([{ reviews: [{ id: 1, user: BOT, submitted_at: T(6), commit_id: 'bbb', state: 'COMMENTED' }], reviewComments: [{ pull_request_review_id: 1 }] }]);
  const c = clock();
  const r = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: false, timeoutSec: 900, intervalSec: 60 }, { forge, ...c });
  assert.equal(r.status, 'already_present');
  assert.equal(r.signal.line_comments, 1);
  assert.equal(r.stale, false);
  assert.equal(forge.posts.length, 0);
});

test('awaitReview: polls until the bot signal lands, then received; times out otherwise', async () => {
  const forge = fakeForge([{}, {}, { issueComments: [receiptAt(B40, 12)], reactions: [{ user: BOT, content: '+1', created_at: T(12) }] }], { head: B40 });
  const c = clock();
  const sleep = async (s) => { await c.sleep(s); forge.advance(); };
  const r = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: false, timeoutSec: 900, intervalSec: 60 }, { forge, now: c.now, sleep });
  assert.equal(r.status, 'received');
  assert.deepEqual([r.signal.kind, r.signal.clean], ['comment', true]);
  assert.equal(r.waited_sec, 120);

  const forge2 = fakeForge([{}]);
  const c2 = clock();
  const r2 = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: false, timeoutSec: 180, intervalSec: 60 }, { forge: forge2, ...c2 });
  assert.equal(r2.status, 'timed_out');
  assert.equal(r2.waited_sec, 180);
  assert.equal(r2.acknowledged_at, null);
});

test('awaitReview: an acknowledged timeout is retry-recommended, an unacknowledged one is not', async () => {
  // 👀 on the trigger proves the bot picked the PR up, so the budget ran out
  // mid-review rather than on nothing. That is the one timeout worth exactly
  // one re-run WITHOUT --request, and the script decides it so the caller does
  // not have to re-derive it from acknowledged_at and signal.
  const acked = { user: { login: 'someone' }, body: '@codex review', created_at: T(5), reactions: { eyes: 1 } };
  const forge = fakeForge([{ issueComments: [acked] }], { head: 'bbb' });
  const c = clock();
  const r = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: false, timeoutSec: 120, intervalSec: 60 }, { forge, ...c });
  assert.equal(r.status, 'timed_out');
  assert.equal(r.acknowledged_at, T(5));
  assert.equal(r.retry_recommended, true);

  // No 👀 anywhere: nothing is in flight, so a re-run would spend the whole
  // budget again on a review that was never started.
  const forge2 = fakeForge([{}]);
  const c2 = clock();
  const r2 = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: false, timeoutSec: 120, intervalSec: 60 }, { forge: forge2, ...c2 });
  assert.equal(r2.status, 'timed_out');
  assert.equal(r2.acknowledged_at, null);
  assert.equal(r2.retry_recommended, false);

  // Timeout-only: a run that got its answer keeps the exact shape it had
  // before this field existed.
  const forge3 = fakeForge([{ issueComments: [receiptAt(B40, 6)], reactions: [{ user: BOT, content: '+1', created_at: T(6) }] }], { head: B40 });
  const c3 = clock();
  const r3 = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: false, timeoutSec: 120, intervalSec: 60 }, { forge: forge3, ...c3 });
  assert.equal(r3.status, 'already_present');
  assert.ok(!('retry_recommended' in r3), 'retry_recommended never rides a non-timeout result');
});

test('awaitReview --request: a stale review (older commit than head) triggers one "@codex review" and waits from then', async () => {
  const stale = { id: 1, user: BOT, submitted_at: T(6), commit_id: 'aaa', state: 'COMMENTED' };
  const fresh = { id: 2, user: BOT, submitted_at: T(12), commit_id: 'bbb', state: 'COMMENTED' };
  const forge = fakeForge([{ reviews: [stale] }, { reviews: [stale, fresh] }], { head: 'bbb' });
  const c = clock();
  const sleep = async (s) => { await c.sleep(s); forge.advance(); };
  const r = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: true, timeoutSec: 900, intervalSec: 60 }, { forge, now: c.now, sleep });
  assert.deepEqual(forge.posts, [{ p: 'repos/acme/notes/issues/42/comments', fields: { body: requestCommentBody('bbb') } }]);
  assert.equal(r.requested, true);
  assert.equal(r.status, 'received');
  assert.equal(r.signal.commit_id, 'bbb');
  assert.equal(r.stale, false);
});

test('awaitReview --request: a 👍 older than the head commit re-requests', async () => {
  const thumbs = { user: BOT, content: '+1', created_at: T(6) };
  const fresh = { id: 9, user: BOT, submitted_at: T(12), commit_id: 'bbb', state: 'COMMENTED' };
  const forge = fakeForge([{ reactions: [thumbs] }, { reactions: [thumbs], reviews: [fresh] }], { head: 'bbb', headCommittedAt: T(8) });
  const c = clock();
  const sleep = async (s) => { await c.sleep(s); forge.advance(); };
  const r = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: true, timeoutSec: 900, intervalSec: 60 }, { forge, now: c.now, sleep });
  assert.equal(forge.posts.length, 1);
  assert.equal(r.requested, true);
  assert.equal(r.status, 'received');
  assert.equal(r.head_committed_at, T(8));
});

test('awaitReview --request: a receipt naming the head does NOT re-request; a 👍 alone, newer than the head commit, does', async () => {
  const thumbsUp = { user: BOT, content: '+1', created_at: T(6) };
  const forge = fakeForge([{ issueComments: [receiptAt(B40, 6)], reactions: [thumbsUp] }], { head: B40, headCommittedAt: T(1) });
  const r = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: true, timeoutSec: 900, intervalSec: 60 }, { forge, ...clock() });
  assert.equal(forge.posts.length, 0);
  assert.equal(r.status, 'already_present');
  assert.equal(r.stale, false);
  const alone = fakeForge([{ reactions: [thumbsUp] }], { head: B40, headCommittedAt: T(1) });
  const asked = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: true, timeoutSec: 0, intervalSec: 60 }, { forge: alone, ...clock() });
  assert.deepEqual([alone.posts.length, asked.status, asked.signal], [1, 'timed_out', null]);
});

test('latestTriggerHead: the head the latest trigger recorded; a later hand-typed trigger names none', () => {
  const bound = { body: requestCommentBody('bbb'), created_at: T(5) };
  assert.equal(latestTriggerHead({ issueComments: [bound] }), 'bbb');
  assert.equal(latestTriggerHead({ issueComments: [bound, { body: REQUEST_COMMENT, created_at: T(6) }] }), null);
  assert.equal(latestTriggerHead({ issueComments: [{ body: REQUEST_COMMENT, created_at: T(4) }, bound] }), 'bbb');
  assert.equal(latestTriggerHead({ issueComments: [] }), null);
});

test('isStale: a comment or quota notice is bound to the head its trigger recorded, not to the committer date', () => {
  // ccc was committed at T(3), before the bot answered at T(6), and pushed after: the committer date alone called it
  // covered, though the trigger the answer belongs to asked about bbb.
  for (const kind of ['comment', 'quota_exhausted']) {
    const signal = { kind, at: T(6), commit_id: null };
    assert.equal(isStale(signal, 'ccc', T(3), 'bbb'), true, `${kind}: answers bbb, so ccc is not covered`);
    assert.equal(isStale(signal, 'ccc', T(9), 'ccc'), false, `${kind}: the trigger named this head, whatever the dates say`);
    assert.equal(isStale(signal, 'ccc', T(3)), false, `${kind}: with no SHA, the committer date still decides`);
    assert.equal(isStale(signal, 'ccc', T(9)), true, `${kind}: with no SHA, the committer date still decides`);
    assert.equal(isStale(signal, null, T(3), 'bbb'), false, `${kind}: an unreadable head keeps the date proxy`);
  }
});

test('latestBotSignal / isStale: a comment\'s "Reviewed commit" line names its commit, and outranks the trigger\'s', () => {
  const head = 'cdc936e80c1f2a3b4c5d6e7f8091a2b3c4d5e6f7';
  const old = '0123456789abcdef0123456789abcdef01234567';
  const body = (sha) => `Codex Review: Didn't find any major issues. :rocket:\n\n**Reviewed commit:** \`${sha.slice(0, 10)}\`\n`;
  const base = { reviews: [], reviewComments: [], reactions: [], reviewer: DEFAULT_REVIEWER, since: T(5) };
  const current = latestBotSignal({ ...base, issueComments: [{ id: 7, user: BOT, created_at: T(6), body: body(head) }] });
  assert.equal(current.commit_id, head.slice(0, 10));
  assert.equal(isStale(current, head, T(9), old), false, 'the line names the head: covered, though the trigger named another');
  const older = latestBotSignal({ ...base, issueComments: [{ id: 8, user: BOT, created_at: T(6), body: body(old) }] });
  assert.equal(isStale(older, head, T(3), head), true, 'the line names an older commit: stale, though the trigger named this head');
  assert.equal(reviewedCommit('### Summary …'), null);
  assert.equal(reviewedCommit(undefined), null);
});

test('acknowledgedForHead: a 👀 that names no head is bound to the head the latest trigger recorded', () => {
  assert.equal(acknowledgedForHead({ at: T(6), headSha: null }, 'ccc', T(3), 'bbb'), false);
  assert.equal(acknowledgedForHead({ at: T(6), headSha: null }, 'ccc', T(9), 'ccc'), true);
  assert.equal(acknowledgedForHead({ at: T(6), headSha: 'ccc' }, 'ccc', T(9), 'bbb'), true, 'the 👀\'s own trigger outranks the latest one');
});

test('awaitReview: a 👍 answering head A does not cover head B, committed before the 👍 but pushed after', async () => {
  const triggerForA = { user: { login: 'someone' }, body: requestCommentBody('bbb'), created_at: T(5), reactions: { eyes: 1 } };
  const frames = [{ issueComments: [triggerForA], reactions: [{ user: BOT, content: '+1', created_at: T(6) }] }];
  const waited = await awaitReview(
    { pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: false, timeoutSec: 60, intervalSec: 60 },
    { forge: fakeForge(frames, { head: 'ccc', headCommittedAt: T(3) }), ...clock() },
  );
  assert.equal(waited.status, 'timed_out', 'the 👍 answers bbb, so the wait for ccc does not end on it');
  assert.equal(waited.signal, null, 'a 👍 is no signal at all');

  const forge = fakeForge(frames, { head: 'ccc', headCommittedAt: T(3) });
  const r = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: true, timeoutSec: 60, intervalSec: 60 }, { forge, ...clock() });
  assert.equal(forge.posts.length, 1, 'ccc was never reviewed, so it gets its own @codex review');
  assert.equal(triggerHeadSha(forge.posts[0].fields.body), 'ccc');
  assert.equal(r.status, 'timed_out');
});

test('awaitReview --request: a 👍 after a trigger for the current head never ends the wait; the receipt naming the head does', async () => {
  const trigger = { user: { login: 'someone' }, body: requestCommentBody(C40), created_at: T(5), reactions: { eyes: 1 } };
  const thumbsUp = { user: BOT, content: '+1', created_at: T(6) };
  const forge = fakeForge([{ issueComments: [trigger], reactions: [thumbsUp] }], { head: C40, headCommittedAt: T(9) });
  const r = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: true, timeoutSec: 60, intervalSec: 60 }, { forge, ...clock() });
  assert.deepEqual([r.status, r.signal, forge.posts.length], ['timed_out', null, 0], 'acknowledged for this head, so nothing more is asked');
  const answered = fakeForge([{ issueComments: [trigger, receiptAt(C40, 6)], reactions: [thumbsUp] }], { head: C40, headCommittedAt: T(9) });
  const done = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: true, timeoutSec: 60, intervalSec: 60 }, { forge: answered, ...clock() });
  assert.deepEqual([done.status, done.signal.clean, answered.posts.length], ['already_present', true, 0]);
});

test('awaitReview: a push that lands mid-wait moves the target — a review of the old head is stale, not received', async () => {
  const oldHeadReview = { id: 1, user: BOT, submitted_at: T(12), commit_id: 'bbb', state: 'COMMENTED' };
  const newHeadReview = { id: 2, user: BOT, submitted_at: T(14), commit_id: 'ccc', state: 'COMMENTED' };
  // frame0: nothing yet (head bbb). frame1: head moved to ccc, bot reviewed bbb. frame2: bot reviewed ccc.
  const forge = fakeForge([{}, { head: 'ccc', reviews: [oldHeadReview] }, { head: 'ccc', reviews: [oldHeadReview, newHeadReview] }], { head: 'bbb' });
  const c = clock();
  const sleep = async (s) => { await c.sleep(s); forge.advance(); };
  const r = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: true, timeoutSec: 900, intervalSec: 60 }, { forge, now: c.now, sleep });
  assert.equal(r.status, 'received');
  assert.equal(r.head_sha, 'ccc');
  assert.equal(r.signal.commit_id, 'ccc');
  assert.equal(r.stale, false);
  // Requested once for bbb (no signal at start) and once more for ccc (old-head review was stale).
  assert.equal(forge.posts.length, 2);

  // Without --request the stale old-head review is never reported as received.
  const forge2 = fakeForge([{}, { head: 'ccc', reviews: [oldHeadReview] }], { head: 'bbb' });
  const c2 = clock();
  const sleep2 = async (s) => { await c2.sleep(s); forge2.advance(); };
  const r2 = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: false, timeoutSec: 180, intervalSec: 60 }, { forge: forge2, now: c2.now, sleep: sleep2 });
  assert.equal(r2.status, 'timed_out');
  assert.equal(r2.head_sha, 'ccc');
  assert.equal(r2.stale, true);
});

test('snapshot reads the head AFTER the signals: a push landing mid-snapshot makes the gathered review stale', async () => {
  // A forge fake whose head advances the moment the reviews are read — i.e. a
  // push lands after the signals are gathered. Head-last ordering must see it.
  const review = { id: 1, user: BOT, submitted_at: T(6), commit_id: 'bbb', state: 'COMMENTED' };
  let head = 'bbb';
  const calls = [];
  const forge = {
    repo: () => 'acme/notes',
    change: () => ({ number: 42 }),
    reviews: () => { calls.push('reviews'); const out = [review]; head = 'ccc'; return out; },
    reviewComments: () => (calls.push('reviewComments'), []),
    conversationComments: () => (calls.push('conversationComments'), []),
    reactions: () => (calls.push('reactions'), []),
    pull: () => (calls.push('pull'), { draft: false, created_at: T(0), head: { sha: head } }),
    commit: () => (calls.push('commit'), { commit: { committer: { date: T(7) } } }),
  };
  const r = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: false, timeoutSec: 0, intervalSec: 60 }, { forge, ...clock() });
  assert.equal(r.head_sha, 'ccc');
  assert.equal(r.stale, true);
  assert.equal(r.status, 'timed_out');
  assert.ok(calls.indexOf('pull') > calls.indexOf('reviews'), 'head is read after the signals');
});

test('awaitReview --request: a fresh review on head does NOT re-request', async () => {
  const forge = fakeForge([{ reviews: [{ id: 2, user: BOT, submitted_at: T(6), commit_id: 'bbb', state: 'COMMENTED' }] }], { head: 'bbb' });
  const r = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: true, timeoutSec: 900, intervalSec: 60 }, { forge, ...clock() });
  assert.equal(forge.posts.length, 0);
  assert.equal(r.status, 'already_present');
});

// Verbatim body of the bot's usage-limit comment,
// posted six seconds after the `@codex review` trigger.
const QUOTA_BODY =
  'You have reached your Codex usage limits for code reviews. You can see your limits in the [Codex usage dashboard](https://chatgpt.com/codex/cloud/settings/usage).\n' +
  'To continue using code reviews, you can upgrade your account or add credits to your account and enable them for code reviews in your [settings](https://chatgpt.com/codex/cloud/settings/code-review).';

test('latestBotSignal: the usage-limit notice is quota_exhausted, never a comment signal', () => {
  assert.equal(isQuotaNotice(QUOTA_BODY), true);
  assert.equal(isQuotaNotice('### Summary …'), false);
  assert.equal(isQuotaNotice(undefined), false);
  const base = { reviews: [], reviewComments: [], reactions: [], reviewer: DEFAULT_REVIEWER, since: T(5) };
  const notice = { id: 5499221496, user: BOT, created_at: T(6), body: QUOTA_BODY };
  const s = latestBotSignal({ ...base, issueComments: [notice] });
  assert.equal(s.kind, 'quota_exhausted');
  assert.equal(s.comment_id, 5499221496);
  assert.equal(s.line_comments, 0);
  // A real task-summary comment keeps its kind.
  assert.equal(latestBotSignal({ ...base, issueComments: [{ ...notice, body: '### Summary …' }] }).kind, 'comment');
  // Staleness follows the comment rule, so a later push can re-request after a top-up.
  assert.equal(isStale(s, 'bbb', T(7)), true);
  assert.equal(isStale(s, 'bbb', T(5)), false);
});

test('awaitReview --request: the quota notice ends the wait as blocked_quota, not received, and is not re-asked', async () => {
  // frame0: nothing on the PR yet → one request. frame1: the bot answers with
  // the usage-limit notice. The wait ends at the first poll: no amount of
  // waiting turns "no credits" into a review, and a second ask buys nothing.
  const notice = { id: 1, user: BOT, created_at: T(11), body: QUOTA_BODY };
  const forge = fakeForge([{}, { issueComments: [notice] }], { head: 'bbb' });
  const c = clock();
  const sleep = async (s) => { await c.sleep(s); forge.advance(); };
  const r = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: true, timeoutSec: 900, intervalSec: 60 }, { forge, now: c.now, sleep });
  assert.equal(r.status, 'blocked_quota');
  assert.equal(r.signal.kind, 'quota_exhausted');
  assert.equal(r.stale, false);
  assert.equal(r.waited_sec, 60, 'stops at the poll that saw the notice, not at the timeout');
  assert.equal(forge.posts.length, 1);
  assert.equal(exitCodeFor(r.status), 3);
  assert.equal(exitCodeFor('timed_out'), 2);
  assert.equal(exitCodeFor('received'), 0);
  assert.equal(exitCodeFor('already_present'), 0);
});

test('awaitReview: a quota notice already answering the trigger is blocked_quota at first look, with no POST', async () => {
  const trigger = { id: 1, user: { login: 'someone' }, created_at: T(5), body: '@codex review', reactions: { eyes: 0 } };
  const notice = { id: 2, user: BOT, created_at: T(6), body: QUOTA_BODY };
  const forge = fakeForge([{ issueComments: [trigger, notice] }], { head: 'bbb', headCommittedAt: T(1) });
  const r = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: true, timeoutSec: 900, intervalSec: 60 }, { forge, ...clock() });
  assert.equal(r.status, 'blocked_quota');
  assert.equal(r.waited_sec, 0);
  assert.equal(forge.posts.length, 0, 'the notice already answers this trigger; asking again only produces another notice');
});

test('awaitReview --request: a quota notice older than the head re-requests once, and a real review then counts (top-up recovery)', async () => {
  const trigger = { id: 1, user: { login: 'someone' }, created_at: T(5), body: '@codex review', reactions: { eyes: 0 } };
  const notice = { id: 2, user: BOT, created_at: T(6), body: QUOTA_BODY };
  const fresh = { id: 9, user: BOT, submitted_at: T(12), commit_id: 'bbb', state: 'COMMENTED' };
  const forge = fakeForge([{ issueComments: [trigger, notice] }, { issueComments: [trigger, notice], reviews: [fresh] }], { head: 'bbb', headCommittedAt: T(8) });
  const c = clock();
  const sleep = async (s) => { await c.sleep(s); forge.advance(); };
  const r = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: true, timeoutSec: 900, intervalSec: 60 }, { forge, now: c.now, sleep });
  assert.equal(forge.posts.length, 1, 'the stale notice predates the head, so the new head is asked once');
  assert.equal(r.status, 'received');
  assert.equal(r.signal.kind, 'review');
});

// Verbatim lead of the bot's notice that its run failed on its side; its help text quotes the trigger.
const FAILURE_BODY =
  'Codex Review: Something went wrong. Try again later by commenting \u201c@codex review\u201d.\n\n```\nUnknown error\n```\n\n' +
  '<details> <summary>About Codex in GitHub</summary>\n\n- Comment "@codex review".\n</details>';
const failedCard = (sha, at) => ({ id: 3, user: BOT, created_at: T(1), updated_at: at, body: `${REVIEW_SUMMARY_CARD_MARKER}\n<!-- codex-review-state:v1 {"code_review":{"commit_sha":"${sha}","has_any_findings":null,"has_unresolved_findings":null,"status":"failed"}} -->` });

test('latestBotSignal: the bot`s failure notice is no signal and no request; the quota notice keeps its kind', () => {
  assert.equal(isFailureNotice(FAILURE_BODY), true);
  assert.equal(isFailureNotice(QUOTA_BODY), false);
  assert.equal(isFailureNotice('A finding: the banner says "Codex Review: Something went wrong."'), false, 'a comment that quotes the phrase is no failure');
  const base = { reviews: [], reviewComments: [], reactions: [], reviewer: DEFAULT_REVIEWER, since: T(5) };
  const notice = { id: 6863267738, user: BOT, created_at: T(6), body: FAILURE_BODY };
  assert.equal(latestBotSignal({ ...base, issueComments: [notice] }), null);
  assert.equal(latestBotSignal({ ...base, issueComments: [failedCard(B40, T(7))] }), null, 'a failed status card is no signal either');
  assert.equal(latestBotSignal({ ...base, issueComments: [{ ...notice, body: QUOTA_BODY }] }).kind, 'quota_exhausted');
  const trigger = { id: 1, user: { login: 'someone' }, created_at: T(5), body: requestCommentBody('bbb') };
  assert.equal(latestTrigger({ issueComments: [trigger, notice] }), T(5), 'the notice quotes the trigger in its help text and is none');
});

test('awaitReview: a failed bot run is no answer, so the wait times out with its retry and posts nothing more', async () => {
  // The bot acknowledged the trigger for the head, then its run failed: by its notice, or by its status card.
  const trigger = { id: 1, user: { login: 'someone' }, created_at: T(5), body: requestCommentBody(B40), reactions: { eyes: 1 } };
  for (const failure of [{ id: 2, user: BOT, created_at: T(6), body: FAILURE_BODY }, failedCard(B40, T(6))]) {
    const forge = fakeForge([{ issueComments: [trigger, failure] }], { head: B40 });
    const c = clock();
    const r = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: true, timeoutSec: 120, intervalSec: 60 }, { forge, now: c.now, sleep: c.sleep });
    assert.deepEqual([r.status, r.retry_recommended, r.signal, forge.posts.length], ['timed_out', true, null, 0], `failure ${failure.id}`);
    assert.equal(r.trigger_at, T(5), 'the trigger is still the request, not the notice');
  }
});

test('awaitReview: a failed bot run with no acknowledgement times out with no retry recommended', async () => {
  const trigger = { id: 1, user: { login: 'someone' }, created_at: T(5), body: requestCommentBody(B40), reactions: { eyes: 0 } };
  const notice = { id: 2, user: BOT, created_at: T(6), body: FAILURE_BODY };
  const forge = fakeForge([{ issueComments: [trigger, notice] }], { head: B40 });
  const c = clock();
  const r = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: false, timeoutSec: 120, intervalSec: 60 }, { forge, now: c.now, sleep: c.sleep });
  assert.deepEqual([r.status, r.retry_recommended, r.signal, r.acknowledged_at, forge.posts.length], ['timed_out', false, null, null, 0]);
});

test('main exits by exitCodeFor, so a blocked_quota run is distinguishable from timed_out and success', () => {
  const src = readFileSync(new URL('../plugins/aidrian/lib/pr-await-review.mjs', import.meta.url), 'utf8');
  assert.match(src, /return exitCodeFor\(result\.status\)/);
  assert.doesNotMatch(src, /status === 'timed_out' \? 2 : 0/);
});

// Verbatim body of the bot's status card on a draft, posted twelve seconds after the `@codex review` trigger.
const RUNNING_CARD_BODY =
  '<!-- codex-pull-request-review-summary -->\n\n## Codex Review Summary\n\nThis comment shows the latest Codex review activity on this pull request.\n\n' +
  '| Review | Status | Commit | Review trigger |\n| --- | --- | --- | --- |\n' +
  '| 📝 **Code Review** | 🔄 **Running** since <relative-time datetime="2026-09-02T14:52:49.448276Z">2026-09-02T14:52:49.448276Z</relative-time> | `c9de3bc` | Manual request |\n\n\n\n' +
  '<details> <summary>ℹ️ About Codex in GitHub</summary>\n<br/>\n\n[Your team has set up Codex to review pull requests in this repo](https://chatgpt.com/codex/cloud/settings/general). Reviews are triggered when you\n- Open a pull request for review\n- Mark a draft as ready\n- Comment "@codex review" or "@codex security review".\n\n' +
  'Codex reacts with 👀 while any review is running, comments if it has suggestions, and reacts with 👍 once all reviews finish with no findings.\n\n</details>';
// The same card after its in-place edit.
const COMPLETED_CARD_BODY = RUNNING_CARD_BODY.replace(
  '🔄 **Running** since <relative-time datetime="2026-09-02T14:52:49.448276Z">2026-09-02T14:52:49.448276Z</relative-time>',
  '✅ **Completed** <relative-time datetime="2026-09-02T15:01:04.856075Z">2026-09-02T15:01:04.856075Z</relative-time>',
);

test('latestBotSignal: the review-summary status card is never a signal, at any status', () => {
  assert.equal(isReviewSummaryCard(RUNNING_CARD_BODY), true);
  assert.equal(isReviewSummaryCard(COMPLETED_CARD_BODY), true);
  assert.equal(isReviewSummaryCard('### Summary …'), false);
  assert.equal(isReviewSummaryCard(undefined), false);
  assert.ok(RUNNING_CARD_BODY.startsWith(REVIEW_SUMMARY_CARD_MARKER));
  const base = { reviews: [], reviewComments: [], reactions: [], reviewer: DEFAULT_REVIEWER, since: T(5) };
  const card = { id: 5511518662, user: BOT, created_at: T(6), body: RUNNING_CARD_BODY };
  // Running: the wait must continue — this is the false `received` that sent a draft toward `gh pr ready`.
  assert.equal(latestBotSignal({ ...base, issueComments: [card] }), null);
  // Completed: still not the signal; the 👍 / review / result comment that accompanies completion is.
  assert.equal(latestBotSignal({ ...base, issueComments: [{ ...card, body: COMPLETED_CARD_BODY }] }), null);
  const withThumbs = latestBotSignal({ ...base, issueComments: [{ ...card, body: COMPLETED_CARD_BODY }], reactions: [{ user: BOT, content: '+1', created_at: T(7) }] });
  assert.equal(withThumbs, null, 'nor is a 👍 beside it');
  // Another shape: the "Didn't find any major issues" result comment lands beside the card and is the comment signal, not the card.
  const result = { id: 5511479468, user: BOT, created_at: T(7), body: "Codex Review: Didn't find any major issues. Another round soon." };
  const withResult = latestBotSignal({ ...base, issueComments: [{ ...card, body: COMPLETED_CARD_BODY }, result] });
  assert.deepEqual([withResult.kind, withResult.comment_id], ['comment', 5511479468]);
  // A quota notice is still classified even when a card sits beside it.
  assert.equal(latestBotSignal({ ...base, issueComments: [card, { id: 3, user: BOT, created_at: T(7), body: QUOTA_BODY }] }).kind, 'quota_exhausted');
});

test('awaitReview --request: a Running card plus 👀 keeps waiting without a second request, and the later review is received', async () => {
  // frame0: nothing on the PR → one request. frame1: 12 s later the card (Running)
  // and the PR-level 👀 are up. frame2: the formal review lands on head.
  const card = { id: 5511518662, user: BOT, created_at: T(11), body: RUNNING_CARD_BODY };
  const eyes = { user: BOT, content: 'eyes', created_at: T(11) };
  const review = { id: 9, user: BOT, submitted_at: T(13), commit_id: 'bbb', state: 'COMMENTED' };
  const forge = fakeForge(
    [{}, { issueComments: [card], reactions: [eyes] }, { issueComments: [{ ...card, body: COMPLETED_CARD_BODY }], reviews: [review] }],
    { head: 'bbb' },
  );
  const c = clock();
  const sleep = async (s) => { await c.sleep(s); forge.advance(); };
  const r = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: true, timeoutSec: 900, intervalSec: 60 }, { forge, now: c.now, sleep });
  assert.equal(r.status, 'received');
  assert.equal(r.signal.kind, 'review');
  assert.equal(r.waited_sec, 120, 'the Running card at the first poll did not end the wait');
  assert.equal(forge.posts.length, 1, 'the acknowledged run is not re-requested');

  // Without a review ever landing, the card alone times out rather than reporting received.
  const forge2 = fakeForge([{}, { issueComments: [card], reactions: [eyes] }], { head: 'bbb' });
  const c2 = clock();
  const sleep2 = async (s) => { await c2.sleep(s); forge2.advance(); };
  const r2 = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: false, timeoutSec: 180, intervalSec: 60 }, { forge: forge2, now: c2.now, sleep: sleep2 });
  assert.equal(r2.status, 'timed_out');
  assert.equal(r2.signal, null);
  assert.equal(r2.acknowledged_at, T(11));
});

test('acknowledgedAt: a review-summary card at/after the trigger says the bot STARTED', () => {
  // Complements the "never a completed signal" test above: the same card that
  // must not end the wait is still evidence the bot picked the trigger up, so
  // --request does not re-ask. Observed: the card
  // landed 7 s after `@codex review`, before any 👀 was visible.
  const trigger = { id: 80, user: { login: 'someone' }, created_at: T(5), body: '@codex review', reactions: { eyes: 0 } };
  const card = { id: 5511518662, user: BOT, created_at: T(6), body: RUNNING_CARD_BODY };
  assert.equal(acknowledgedAt({ reactions: [], issueComments: [trigger, card], reviewer: DEFAULT_REVIEWER, since: T(5) }), T(6));
  // The card is created once per PR and reused, so one predating this trigger
  // acknowledges nothing — a later run falls back to the 👀 reaction.
  assert.equal(acknowledgedAt({ reactions: [], issueComments: [trigger, { ...card, created_at: T(4) }], reviewer: DEFAULT_REVIEWER, since: T(5) }), null);
  // A non-bot author posting the marker is not an acknowledgement either.
  assert.equal(
    acknowledgedAt({ reactions: [], issueComments: [{ ...card, user: { login: 'someone' } }], reviewer: DEFAULT_REVIEWER, since: T(5) }),
    null,
  );
});

test('acknowledgedAt: with NO trigger on the PR, a leftover card acknowledges nothing and --request still asks', () => {
  // The card is created once per PR and edited in place, so it carries no
  // per-run identity. On a PR holding a card from an earlier automatic
  // review but no `@codex review` comment, latestTrigger() is null and every
  // card passed the `!since` branch of the filter — so --request read the stale
  // card as "already working", skipped the trigger on every poll, and timed out
  // without ever requesting the review it was invoked for.
  const card = { id: 5511518662, user: BOT, created_at: T(6), body: RUNNING_CARD_BODY };
  assert.equal(acknowledgedAt({ reactions: [], issueComments: [card], reviewer: DEFAULT_REVIEWER, since: null }), null);
  // Reachability: the card's own "About Codex in GitHub" block quotes the
  // trigger phrase, so a plain substring match dated `since` to the card and
  // the acknowledgement clause then read that same card as answering it.
  assert.ok(RUNNING_CARD_BODY.toLowerCase().includes(REQUEST_COMMENT), 'the card quotes the trigger phrase');
  assert.equal(latestTrigger({ pr: {}, timeline: [], issueComments: [card] }), null);
  // A real request still triggers, card or no card.
  const trigger = { id: 80, user: { login: 'someone' }, created_at: T(5), body: '@codex review' };
  assert.equal(latestTrigger({ pr: {}, timeline: [], issueComments: [card, trigger] }), T(5));
});

test('awaitReview --request: a leftover card with no trigger does not suppress the request', async () => {
  const card = { id: 5511518662, user: BOT, created_at: T(6), body: RUNNING_CARD_BODY };
  const forge = fakeForge([{ issueComments: [card] }], { head: 'bbb' });
  const c = clock();
  const sleep = async (s) => { await c.sleep(s); forge.advance(); };
  const r = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: true, timeoutSec: 120, intervalSec: 60 }, { forge, now: c.now, sleep });
  assert.equal(r.status, 'timed_out');
  assert.equal(forge.posts.length, 1, 'the trigger was posted despite the leftover card');
  assert.deepEqual(forge.posts[0].fields, { body: requestCommentBody('bbb') });
});

test('acknowledgement: a trigger naming a head outranks a NEWER status card, which decides only when nothing names one', () => {
  // The card is posted after the trigger it answers, so a newest-first sort
  // always picked it on a PR's first run — and the card carries no marker, so
  // that discarded the SHA the trigger recorded and fell back to the
  // committer-date proxy the marker exists to replace.
  const card = { id: 5511518662, user: BOT, created_at: T(6), body: RUNNING_CARD_BODY };
  const bound = { id: 80, user: { login: 'someone' }, created_at: T(5), body: requestCommentBody('bbb'), reactions: { eyes: 1 } };
  assert.deepEqual(
    acknowledgement({ reactions: [], issueComments: [bound, card], reviewer: DEFAULT_REVIEWER, since: T(5) }),
    { at: T(5), headSha: 'bbb' },
    'the reacted trigger wins, and `acknowledged_at` is its own instant',
  );
  // Order in the payload does not decide it either.
  assert.deepEqual(
    acknowledgement({ reactions: [], issueComments: [card, bound], reviewer: DEFAULT_REVIEWER, since: T(5) }),
    { at: T(5), headSha: 'bbb' },
  );
  // Legacy: a human-typed trigger names no head, so the newest candidate still
  // decides and the committer-date fallback is untouched.
  assert.deepEqual(
    acknowledgement({ reactions: [], issueComments: [{ ...bound, body: REQUEST_COMMENT }, card], reviewer: DEFAULT_REVIEWER, since: T(5) }),
    { at: T(6), headSha: null },
  );
  // A trigger the bot has not reacted to is not an acknowledgement at all, so
  // the card is still what answers here.
  assert.deepEqual(
    acknowledgement({ reactions: [], issueComments: [{ ...bound, reactions: { eyes: 0 } }, card], reviewer: DEFAULT_REVIEWER, since: T(5) }),
    { at: T(6), headSha: null },
  );
});

test('awaitReview --request: a first-run card does not override the SHA-bound trigger, so the new head still gets its request', async () => {
  // The finding. Head bbb is triggered and acknowledged; the card lands at
  // T(6). Head ccc was committed at T(3) — BEFORE the card — and pushed only
  // after it. Preferring the card by recency threw away the trigger's SHA, and
  // the committer-date proxy then read the card as covering ccc: no trigger was
  // ever posted for it and the wait could not end in a review.
  const card = { id: 5511518662, user: BOT, created_at: T(6), body: RUNNING_CARD_BODY };
  const triggerForA = { id: 80, user: { login: 'someone' }, created_at: T(5), body: requestCommentBody('bbb'), reactions: { eyes: 1 } };
  const comments = [triggerForA, card];
  const forge = fakeForge(
    [{ issueComments: comments }, { head: 'ccc', headCommittedAt: T(3), issueComments: comments }],
    { head: 'bbb', headCommittedAt: T(1) },
  );
  const c = clock();
  const sleep = async (s) => { await c.sleep(s); forge.advance(); };
  const r = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: true, timeoutSec: 120, intervalSec: 60 }, { forge, now: c.now, sleep });
  assert.equal(r.status, 'timed_out');
  assert.equal(r.head_sha, 'ccc');
  assert.equal(forge.posts.length, 1, 'the head the bot never saw gets its own @codex review, card or no card');
  assert.equal(forge.posts[0].fields.body, requestCommentBody('ccc'));
  assert.equal(r.retry_recommended, false, 'no acknowledgement covers ccc, so a re-run without --request cannot help');
});

test('awaitReview --request: a first-run card does not override a trigger naming the CURRENT head either', async () => {
  // The other direction, same precedence: the head's committer date is newer
  // than the card, which the date proxy alone calls stale — but the trigger
  // names this exact SHA, so the review in flight is this head's and a second
  // ask would only cost a run.
  const card = { id: 5511518662, user: BOT, created_at: T(6), body: RUNNING_CARD_BODY };
  const triggerForB = { id: 80, user: { login: 'someone' }, created_at: T(5), body: requestCommentBody('ccc'), reactions: { eyes: 1 } };
  const forge = fakeForge([{ issueComments: [triggerForB, card] }], { head: 'ccc', headCommittedAt: T(9) });
  const r = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: true, timeoutSec: 120, intervalSec: 60 }, { forge, ...clock() });
  assert.equal(r.status, 'timed_out');
  assert.equal(forge.posts.length, 0, 'the bot is mid-review on this exact head');
  assert.equal(r.acknowledged_at, T(5), 'the trigger the bot reacted to is the acknowledgement, not the card beside it');
  assert.equal(r.retry_recommended, true, 'a review for ccc is in flight, so one re-run WITHOUT --request is worth its wait');
});

test('awaitReview: --max-rounds stops before the request that would start one round too many', async () => {
  const rounds = (n) => Array.from({ length: n }, (_, i) => ({ id: i + 1, user: BOT, submitted_at: T(1), commit_id: 'aaa', state: 'COMMENTED' }));
  const human = { id: 99, user: { login: 'someone' }, submitted_at: T(1), commit_id: 'aaa', state: 'COMMENTED' };
  assert.equal(codexRounds([...rounds(3), human], DEFAULT_REVIEWER), 3, 'only the bot reviews count');
  assert.equal(codexRounds(undefined, DEFAULT_REVIEWER), 0);

  // At the limit, with head ahead of the last review: nothing is posted.
  const atLimit = fakeForge([{ reviews: rounds(10) }], { head: 'bbb' });
  const c1 = clock();
  const r = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: true, maxRounds: 10, timeoutSec: 120, intervalSec: 60 }, { forge: atLimit, ...c1 });
  assert.equal(r.status, 'round_limit');
  assert.equal(r.codex_rounds, 10);
  assert.equal(r.max_rounds, 10);
  assert.equal(r.requested, false);
  assert.equal(atLimit.posts.length, 0);
  assert.equal(exitCodeFor(r.status), 4);

  // The default applies when the caller passes no limit.
  const byDefault = fakeForge([{ reviews: rounds(3) }], { head: 'bbb' });
  const c2 = clock();
  const d = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: true, timeoutSec: 120, intervalSec: 60 }, { forge: byDefault, ...c2 });
  assert.equal(d.status, 'round_limit');
  assert.equal(d.max_rounds, 3);

  // Human raised the limit: the request goes out.
  const raised = fakeForge([{ reviews: rounds(10) }], { head: 'bbb' });
  const c3 = clock();
  const up = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: true, maxRounds: 15, timeoutSec: 60, intervalSec: 60 }, { forge: raised, ...c3 });
  assert.equal(up.status, 'timed_out');
  assert.equal(raised.posts.length, 1);
  assert.equal(up.codex_rounds, 10, 'every status reports the round count');
  assert.ok(!('max_rounds' in up), 'only round_limit names the limit');

  // A review that already covers head is reported, never refused: no request is needed.
  const covered = fakeForge([{ reviews: [...rounds(9), { id: 50, user: BOT, submitted_at: T(2), commit_id: 'bbb', state: 'COMMENTED' }] }], { head: 'bbb' });
  const c4 = clock();
  const ok = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: true, maxRounds: 10, timeoutSec: 60, intervalSec: 60 }, { forge: covered, ...c4 });
  assert.equal(ok.status, 'already_present');
  assert.equal(covered.posts.length, 0);
});

// A project whose own config keeps the inbox in `<root>/state`, beside its checkout and away from the developer's state folder, and a run of
// `await-review --request` on a pull request with `reviews` bot reviews, at the default limit of 3.
function roundsProject(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'aidrian-rounds-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const base = path.join(root, 'repo');
  mkdirSync(path.join(base, '.aidrian'), { recursive: true });
  writeFileSync(path.join(base, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: '../state' }, github: { extraRounds: 'off' } }));
  const project = projectAt(base);
  const { config } = loadConfig(project);
  assert.equal(inboxPath(project, config), path.join(root, 'state/lessons/inbox.jsonl'));
  const log = t.mock.method(console, 'log', () => {});
  const run = ({ reviews = 3, args = [], settings = config, proj = project, issueComments = [] } = {}) => {
    const rounds = Array.from({ length: reviews }, (_, i) => ({ id: i + 1, user: BOT, submitted_at: T(1), commit_id: 'aaa', state: 'COMMENTED' }));
    return runAwaitReview(['42', '--request', ...args], settings, proj, { forge: fakeForge([{ reviews: rounds, issueComments }], { head: 'bbb' }), ...clock() });
  };
  return { project, config, log, run, all: () => lessons(inboxPath(project, config)) };
}

test('with no review bot, await-review ends at once as no_reviewer, exit 0, and runs no gh', async (t) => {
  const { config, log, project } = roundsProject(t);
  const forge = new Proxy({}, { get: () => () => assert.fail('no gh call') });
  const sleep = () => assert.fail('no wait');
  const off = { ...config, github: { ...config.github, reviewer: null } };
  assert.equal(await runAwaitReview(['42', '--request'], off, project, { forge, sleep }), 0);
  assert.equal(await runAwaitReview(['--request', '--reviewer', 'none'], config, project, { forge, sleep }), 0);
  assert.deepEqual(log.mock.calls.map((call) => JSON.parse(call.arguments[0])), [
    { status: 'no_reviewer', pr: 42, repo: null, reviewer: null, requested: false, signal: null, waited_sec: 0 },
    { status: 'no_reviewer', pr: null, repo: null, reviewer: null, requested: false, signal: null, waited_sec: 0 },
  ]);
  assert.equal(exitCodeFor('no_reviewer'), 0);
});

test('runAwaitReview: the round limit becomes one lesson per pull request in the project\'s inbox', async (t) => {
  const { config, log, run, all } = roundsProject(t);
  assert.equal(await run(), 4);
  assert.equal(await run(), 4);
  assert.equal(await run({ proj: null }), 4, 'no project, no lesson');
  assert.equal(await run({ settings: { ...config, lessons: { ...config.lessons, auto: false } } }), 4);
  assert.equal(JSON.parse(log.mock.calls[0].arguments[0]).status, 'round_limit', 'the result prints as before');
  const [only, ...rest] = all();
  assert.deepEqual([only.key, only.seen, only.target, only.evidence, rest.length], ['review-rounds', 1, 'project', ['https://github.com/acme/notes/pull/42'], 0]);
});

test('runAwaitReview: a re-run at the same round count is the same event and never reopens a resolved lesson', async (t) => {
  const { project, config, run, all } = roundsProject(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-10-29T12:00:00Z') });
  const later = () => t.mock.timers.tick(60_000);
  await run();
  const [first] = all();
  later();
  appendRow(inboxPath(project, config), { event: 'resolve', id: first.id, at: new Date().toISOString(), outcome: 'mechanism', link: 'abc1234' });
  later();
  await run();
  await run();
  assert.deepEqual([all()[0].status, all()[0].seen, all()[0].resolutions[0].recurred], ['resolved', 1, 0], 'the same pull request at the same count again is no new event');
  later();
  await run({ reviews: 4 });
  later();
  await run({ args: ['--repo', 'acme/other'] });
  await run({ args: ['--repo', 'acme/other'] });
  const [only, ...rest] = all();
  assert.deepEqual(
    [only.status, only.reopened, only.seen, only.resolutions[0].recurred, rest.length],
    ['open', 1, 3, 2, 0],
    'a new round count and another pull request are one occurrence each',
  );
});

test('awaitReview: a push mid-wait past the limit ends with round_limit, not received', async () => {
  const rounds = (n, commit) => Array.from({ length: n }, (_, i) => ({ id: i + 1, user: BOT, submitted_at: T(2), commit_id: commit, state: 'COMMENTED' }));
  // frame0: 9 reviews, head bbb unreviewed → one request. frame1: the 10th review
  // answers bbb, then a push moves head to ccc, which would need an 11th round.
  const forge = fakeForge([{ reviews: rounds(9, 'aaa') }, { reviews: rounds(10, 'bbb'), head: 'ccc' }], { head: 'bbb' });
  const c = clock();
  const sleep = async (sec) => { await c.sleep(sec); forge.advance(); };
  const r = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: true, maxRounds: 10, timeoutSec: 300, intervalSec: 60 }, { forge, now: c.now, sleep });
  assert.equal(r.status, 'round_limit');
  assert.equal(forge.posts.length, 1, 'only the request under the limit went out');
  assert.deepEqual([r.requested_head, r.head_sha], ['bbb', 'ccc'], 'the request names the head it asked about, not the last head seen');
  assert.equal(exitCodeFor(r.status), 4);
});

test('a raised limit is recorded in the request and kept by later runs only under the Human`s override', async () => {
  const rounds = (n) => Array.from({ length: n }, (_, i) => ({ id: i + 1, user: BOT, submitted_at: T(1), commit_id: 'aaa', state: 'COMMENTED' }));
  assert.ok(requestCommentBody('bbb', 15).includes('<!-- pr-await-review: max-rounds=15 -->'));
  assert.ok(!requestCommentBody('bbb', 3).includes('max-rounds'), 'the default is never recorded');
  const raised = { user: { login: 'someone' }, author_association: 'MEMBER', created_at: T(1), body: requestCommentBody('aaa', 15) };
  const quoted = { user: { login: 'someone' }, author_association: 'MEMBER', created_at: T(1), body: 'see `<!-- pr-await-review: max-rounds=99 -->`' };
  assert.equal(recordedMaxRounds([raised, quoted]), 15, 'a marker outside a request raises nothing');
  assert.equal(recordedMaxRounds([]), null);

  // Without the override, the cap the run was given holds: a recorded 15 raises nothing.
  const held = fakeForge([{ reviews: rounds(12), issueComments: [raised] }], { head: 'bbb' });
  const plain = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: true, timeoutSec: 60, intervalSec: 60 }, { forge: held, ...clock() });
  assert.deepEqual([plain.status, held.posts.length], ['round_limit', 0]);

  // A bare --request (default 10) on a PR with 12 reviews and a recorded 15 still asks, under the Human's override.
  const forge = fakeForge([{ reviews: rounds(12), issueComments: [raised] }], { head: 'bbb' });
  const c = clock();
  const r = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: true, keepRecordedCap: true, timeoutSec: 60, intervalSec: 60 }, { forge, ...c });
  assert.equal(r.status, 'timed_out');
  assert.equal(forge.posts.length, 1);
  assert.ok(forge.posts[0].fields.body.includes('max-rounds=15'), 'the raised limit rides on every later request');
});

// #258: anyone can post a request with a marker on a public repository, so a recorded cap counts only from a request a
// member or the session's own account posted (forges/index.mjs ownComment).
test('a recorded cap counts only from a member`s or the session`s own request, under the Human`s override', async () => {
  const rounds = (n) => Array.from({ length: n }, (_, i) => ({ id: i + 1, user: BOT, submitted_at: T(1), commit_id: 'aaa', state: 'COMMENTED' }));
  const request = (who, association, cap = 999) => ({ user: { login: who }, author_association: association, created_at: T(1), body: requestCommentBody('aaa', cap) });
  const wait = async (comments, viewer) => {
    const forge = fakeForge([{ reviews: rounds(12), issueComments: comments }], { head: 'bbb', viewer });
    const r = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: true, keepRecordedCap: true, timeoutSec: 60, intervalSec: 60 }, { forge, ...clock() });
    return r.recorded_cap_unread ? [r.status, forge.posts.length, r.recorded_cap_unread] : [r.status, forge.posts.length];
  };
  // An outsider's 999 raises nothing: the cap the run was given holds, and nothing is asked.
  assert.deepEqual(await wait([request('mallory', 'NONE')]), ['round_limit', 0]);
  // The session's own account, in another letter case, counts with no membership.
  assert.deepEqual(await wait([request('Session-Bot', 'NONE', 15)]), ['timed_out', 1]);
  // A login that cannot be read matches no one: a member's marker still counts, an outsider's does not.
  const broken = () => { throw new Error('gh: HTTP 403 Resource not accessible by integration'); };
  // The result names the failed read, since the cap it reports may not be the one recorded.
  assert.deepEqual(await wait([request('mallory', 'NONE')], broken), ['round_limit', 0, "the session's account login could not be read (gh: HTTP 403 Resource not accessible by integration)"]);
  assert.deepEqual(await wait([request('amy', 'COLLABORATOR', 15)], broken), ['timed_out', 1], 'no comment needed the login, so nothing failed');
  assert.deepEqual(await wait([request('mallory', 'NONE')], () => null), ['round_limit', 0, "the forge named no login for the session's account"]);
});

test('ownComment reads the login once, only for a comment no member wrote, and an empty or failed read matches no one', () => {
  let calls = 0;
  const counted = (login) => ownComment({ viewer: () => (calls += 1, login) });
  const member = { user: { login: 'amy' }, author_association: 'OWNER', body: requestCommentBody('aaa', 15) };
  const outsider = { user: { login: 'mallory' }, author_association: 'NONE', body: requestCommentBody('aaa', 20) };
  assert.equal(recordedMaxRounds([member, member], counted('session-bot')), 15);
  assert.equal(calls, 0, 'every marked request is a member`s: the login is never read');
  const own = counted('session-bot');
  assert.equal(recordedMaxRounds([member, outsider, outsider], own), 15);
  assert.equal(calls, 1, 'read once for the predicate');
  assert.equal(own.viewerFailure(), null);
  const empty = ownComment({ viewer: () => '' });
  assert.equal(empty({ user: { login: '' }, author_association: 'NONE' }), false, 'an empty login never matches an empty read');
  assert.equal(empty({ user: { login: 'mallory' }, author_association: 'NONE' }), false);
  assert.match(empty.viewerFailure(), /named no login/u);
  const failed = ownComment({ viewer: () => { throw new Error('gh: HTTP 403'); } });
  assert.equal(failed(outsider), false);
  assert.equal(failed(member), true);
  assert.match(failed.viewerFailure(), /could not be read \(gh: HTTP 403\)/u);
  assert.equal(recordedMaxRounds([outsider]), null, 'with no predicate, only a member`s request counts');
});

// #235: an approved `--max-rounds 6` after an earlier request recorded 10 ran to 10. A run of `await-review --request` under
// the Human's override, at the default cap of 3, on a pull request with `reviews` bot reviews and that recorded 10.
async function underOverride(t, reviews, args) {
  const config = { github: { reviewer: DEFAULT_REVIEWER, maxReviewRounds: 3, reviewGate: { enabled: false } } };
  const recorded = { user: { login: 'someone' }, author_association: 'MEMBER', created_at: T(1), body: requestCommentBody('aaa', 10) };
  const log = t.mock.method(console, 'log', () => {});
  const rounds = Array.from({ length: reviews }, (_, i) => ({ id: i + 1, user: BOT, submitted_at: T(1), commit_id: 'aaa', state: 'COMMENTED' }));
  const forge = fakeForge([{ reviews: rounds, issueComments: [recorded] }], { head: 'bbb' });
  const code = await runAwaitReview(['42', '--request', '--timeout-sec', '60', ...args], config, null, { forge, env: { [ROUNDS_OVERRIDE]: '1' }, ...clock() });
  return { code, posts: forge.posts, out: JSON.parse(log.mock.calls.at(-1).arguments[0]) };
}

test('under the override, an approved --max-rounds 6 at 6 reviews stops there, not at a recorded 10', async (t) => {
  const { code, posts, out } = await underOverride(t, 6, ['--max-rounds', '6']);
  assert.deepEqual([code, out.status, posts.length, out.max_rounds], [4, 'round_limit', 0, 6]);
});

test('under the override, an approved --max-rounds 6 records 6 in its request, not a recorded 10', async (t) => {
  const { posts } = await underOverride(t, 5, ['--max-rounds', '6']);
  assert.equal(posts.length, 1);
  assert.match(posts[0].fields.body, /max-rounds=6 /u);
  assert.doesNotMatch(posts[0].fields.body, /max-rounds=10/u);
});

test('under the override with no --max-rounds, the recorded cap still carries over', async (t) => {
  const { posts } = await underOverride(t, 5, []);
  assert.equal(posts.length, 1);
  assert.match(posts[0].fields.body, /max-rounds=10 /u);
});

test('REQUEST_INSTRUCTIONS asks for every location of a repeated mistake in one finding', () => {
  assert.match(REQUEST_INSTRUCTIONS, /same mistake/);
  assert.match(REQUEST_INSTRUCTIONS, /every other location in that one finding/);
});

test('config.json github.reviewer and github.maxReviewRounds are the defaults, and flags still win', () => {
  const fromConfig = parseArgs([], { reviewer: 'review-bot[bot]', maxRounds: 4 });
  assert.deepEqual([fromConfig.reviewer, fromConfig.maxRounds, fromConfig.timeoutSec], ['review-bot[bot]', 4, 840]);
  assert.deepEqual(parseArgs(['--reviewer', 'other[bot]', '--max-rounds', '6'], { reviewer: 'review-bot[bot]', maxRounds: 4 }).maxRounds, 6);
});

test('aidrian pr prints its usage for an unknown action, and await-review reports a bad flag on one line', () => {
  const cli = new URL('../plugins/aidrian/bin/aidrian', import.meta.url).pathname;
  const unknown = spawnSync(cli, ['pr', 'merge'], { encoding: 'utf8' });
  assert.deepEqual([unknown.status, unknown.stderr], [1, [
    'usage: aidrian pr review [PR] [--with-bot] [--max-rounds N] [--quota-fallback agent:NAME|human]',
    '               [--repo OWNER/NAME]',
    '       aidrian pr signoff-status PR --head SHA --json',
    '       aidrian pr signoff PR (--flow ID [--overrule INVARIANT --reason TEXT] | --stage NAME) --head',
    '               SHA [--repo OWNER/NAME] [--check]',
    '       aidrian pr signoff PR --flow ID --accept INVARIANT --evidence URL --reason TEXT --head SHA',
    '               [--repo OWNER/NAME] [--check]',
    '       aidrian pr signoff PR --last [--repo OWNER/NAME] [--check]',
    '       aidrian pr settle PR --flow ID (--accept INVARIANT --evidence URL | --overrule INVARIANT)',
    '               --reason TEXT --head SHA --judge AGENT [--repo OWNER/NAME] [--check]',
    '       aidrian pr ingest PR --head SHA --source TEXT [--repo OWNER/NAME] [--check] FILE...',
    '       aidrian pr extend PR --verdict extend|stop|land --reason TEXT [--head SHA] [--judge AGENT_ID]',
    '               [--check ID]',
    '       aidrian pr extend PR --human approve|deny [--check ID]',
    '       aidrian pr waive PR --verdict waive --reason TEXT --judge AGENT_ID [--head SHA]',
    '       aidrian pr waive PR --verdict refuse --reason TEXT [--head SHA] [--judge AGENT_ID]',
    '       aidrian pr waive PR --gate [--json]',
    '       aidrian pr delegate PR --issue N|OWNER/NAME#N|URL [--head SHA] [--repo OWNER/NAME]',
    '       aidrian pr file-findings PR --issue N|OWNER/NAME#N|URL [--head SHA] [--repo OWNER/NAME]',
    '       aidrian pr file-residuals PR [--security] --brief [--head SHA] [--repo OWNER/NAME]',
    '       aidrian pr file-residuals PR [--security] --issue N|OWNER/NAME#N|URL --judge AGENT_ID',
    '               --verdict-file FILE [--head SHA] [--repo OWNER/NAME]',
    '       aidrian pr await-review [PR] [--request] [--max-rounds N] [--head SHA] [--repo OWNER/NAME]',
    '       aidrian pr request PR [--kind request|review] [--head SHA] [--repo OWNER/NAME]',
    '       aidrian pr attest PR --head SHA --reviewer WHO --findings N --fixed N [--note T]',
    '               [--repo OWNER/NAME]',
    '       aidrian pr attest PR --pass ID --head SHA --reviewer WHO',
    '               (--findings N --fixed N [--accepted N] | --findings-file FILE) [--settings DIGEST]',
    '               [--verdicts FILE|-] [--repo OWNER/NAME]',
    '       aidrian pr attest PR --check',
    '       aidrian pr checks [PR] [-R OWNER/REPO] [--head SHA] [--wait] [--timeout-sec N]',
    '               [--interval-sec N] [--json]',
    '       aidrian pr ready-wait PR [-R [HOST/]OWNER/REPO] [--timeout-sec N] [--interval-sec N]',
    '       aidrian pr reviewed-head PR [--repo [HOST/]OWNER/NAME]',
    '       aidrian pr auto-merge [PR] [--json] [--check] [--standalone]',
    '       aidrian pr resolve URL|NUMBER',
    '       aidrian pr disposition --severity S [--likelihood L --affects A] [--cost C] [--cites RULE]',
    '               [--source bot [--round N]]',
    '       aidrian pr disposition --manifest FILE',
    '       aidrian pr disposition --vocab',
    '       aidrian pr project-hash',
    '       aidrian pr product-feedback status PR [--json]',
    '       aidrian pr product-feedback record PR [--report FILE] [--items FILE]',
    '               [--none-found --read-by product-manager]',
    '       aidrian pr product-feedback answer PR ITEM DECISION [--by WHO] [--reason T] [--issue K]',
    '               [--url U] [--doc D]',
    '       aidrian pr product-feedback recheck PR ITEM confirmed|reopened [--note T]',
    '       aidrian pr product-feedback post PR --body-file FILE',
    '       aidrian pr product-feedback items PR [--json]',
    '       aidrian pr product-feedback diff PR',
    '',
  ].join('\n')]);
  const bad = spawnSync(cli, ['pr', 'await-review', '--bogus'], { encoding: 'utf8' });
  assert.deepEqual([bad.status, bad.stderr], [1, 'aidrian pr await-review: unknown argument: --bogus\n']);
});

test('localGit: the pushed head is the upstream of the same branch in the same repository; behind needs a known ancestor', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aidrian-await-git-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => spawnSync('git', args, { cwd: dir, encoding: 'utf8' }).stdout.trim();
  git('init', '-q', '-b', 'feat');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'a');
  const a = git('rev-parse', 'HEAD');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'c');
  const c = git('rev-parse', 'HEAD');
  git('remote', 'add', 'origin', 'git@github.com:Acme/Notes.git');
  git('update-ref', 'refs/remotes/origin/feat', c);
  git('config', 'branch.feat.remote', 'origin');
  git('config', 'branch.feat.merge', 'refs/heads/feat');
  const local = localGit(dir);
  assert.equal(local.pushedHead('acme/notes', 'feat'), c);
  assert.equal(local.pushedHead('other/notes', 'feat'), null, 'a fork or another repository with the same branch name');
  assert.equal(local.pushedHead('acme/notes', 'main'), null);
  // process-proof: git pushes origin to a fork, so origin/feat can name a commit acme/notes never received.
  git('config', 'remote.origin.pushurl', 'git@github.com:fork/Notes.git');
  const toFork = local.pushedHead('acme/notes', 'feat');
  // process-proof: origin pushes back to its fetch URL before the push-rewrite case.
  git('config', '--unset', 'remote.origin.pushurl');
  // process-proof: git still fetches origin from acme/notes but rewrites every push to another host.
  git('config', 'url.git@ghe.example.com:.pushInsteadOf', 'git@github.com:');
  const rewritten = local.pushedHead('acme/notes', 'feat');
  // process-proof: a folder on disk whose path holds github.com/acme/notes is no GitHub remote, for fetch and push alike.
  git('config', 'remote.origin.url', '/srv/mirrors/github.com/acme/notes.git');
  const onDisk = local.pushedHead('acme/notes', 'feat');
  // process-proof: a host whose name only ends in github.com is another host, though its path is acme/notes.
  git('config', 'remote.origin.url', 'https://mirror-github.com/acme/notes.git');
  const otherHost = local.pushedHead('acme/notes', 'feat');
  assert.deepEqual({ toFork, rewritten, onDisk, otherHost }, { toFork: null, rewritten: null, onDisk: null, otherHost: null },
    'a push URL, pushInsteadOf, or remote naming another repository');
  assert.equal(local.behind(a, c), true);
  assert.equal(local.behind(c, a), false);
  assert.equal(local.behind(c, c), false);
  assert.equal(local.behind('0123456789abcdef0123456789abcdef01234567', c), false, 'a commit git does not have');
});

test('raising --max-rounds past the config cap needs the Human override, whatever the reviewer', async () => {
  assert.equal(roundCapProblem(3, 3, {}), null, 'at the cap');
  assert.equal(roundCapProblem(2, 3, {}), null, 'a lower cap always runs');
  assert.match(roundCapProblem(5, 3, {}) ?? '', /AskUserQuestion.*AIDRIAN_ALLOW_EXTRA_ROUNDS=1 goes inline on this exact command/);
  assert.equal(roundCapProblem(5, 3, { [ROUNDS_OVERRIDE]: '1' }), null);
  const config = { github: { reviewer: 'someone[bot]', maxReviewRounds: 3, reviewGate: { enabled: false } } };
  const forge = new Proxy({}, { get: () => () => {
    throw new Error('gh must not run');
  } });
  const errors = [];
  const error = console.error;
  console.error = (line) => errors.push(line);
  try {
    assert.equal(await runAwaitReview(['42', '--request', '--max-rounds', '9'], config, null, { forge, env: {} }), 1);
  } finally {
    console.error = error;
  }
  assert.match(errors.join('\n'), /goes past config\.json github\.maxReviewRounds \(3\)/);
});

// The bot's answers on a draft, as it posted them on a pull request: the clean receipt, and the status card whose
// machine state says the code review of the head left nothing unresolved. Its two flags can differ.
const RECEIPT_BODY = (sha) => `<!-- codex-review-receipt:v1 -->\n\nCodex Review: Didn't find any major issues. Breezy!\n\n**Reviewed commit:** \`${sha.slice(0, 10)}\`\n\n<details> <summary>About Codex in GitHub</summary>\n</details>`;
const STATE_CARD_BODY = (sha, unresolved, any = unresolved) => `<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 {"code_review":{"commit_sha":"${sha}","has_any_findings":${any},"has_unresolved_findings":${unresolved},"status":"completed"},"security_review":{"commit_sha":null,"has_any_findings":null,"has_unresolved_findings":null,"status":null}} -->\n\n<details>\n<summary><strong>Codex Review Summary</strong>: Completed</summary>\n</details>`;

test('runAwaitReview: a round limit after a clean last bot round records no lesson', async (t) => {
  const { log, run, all } = roundsProject(t);
  const receipt = { id: 90, user: BOT, created_at: T(2), body: RECEIPT_BODY('3871361bfb9f6e701a03438b1e300b0e921b909b') };
  assert.equal(await run({ issueComments: [receipt] }), 4);
  const printed = JSON.parse(log.mock.calls[0].arguments[0]);
  assert.deepEqual([printed.status, printed.signal?.clean], ['round_limit', true], 'the cap stands as before, on a clean last answer');
  assert.deepEqual(all(), [], 'the clean last round leaves the inbox empty');
  assert.deepEqual([lastBotRoundOpen(null), lastBotRoundOpen({ kind: 'review' }), lastBotRoundOpen({ kind: 'comment', clean: true })], [true, true, false]);
  const approval = { kind: 'review', state: 'APPROVED', line_comments: 0 };
  assert.deepEqual([lastBotRoundOpen(approval), lastBotRoundOpen({ ...approval, line_comments: 1 }), lastBotRoundOpen({ kind: 'thumbs_up' })], [false, true, false], 'an approval with no inline comment is clean, as the review stage reads it');
});

test('latestBotSignal: a draft`s clean receipt, or a card with nothing unresolved on its commit, is a clean comment; other comments are not', () => {
  const head = '3871361bfb9f6e701a03438b1e300b0e921b909b';
  const base = { reviews: [], reviewComments: [], reactions: [], reviewer: DEFAULT_REVIEWER, since: T(5) };
  const at = (body, m = 7, id = 1) => ({ id, user: BOT, created_at: T(m), body });
  assert.equal(isCleanReceipt(RECEIPT_BODY(head)), true);
  assert.equal(isCleanReceipt(QUOTA_BODY), false);
  // Only the receipt's layout is clean: its marker first, the phrase leading the text after it, and the reviewed commit.
  const quoting = `Codex Review: The UI says "didn't find any major issues" even when validation fails; fix this regression.\n\n**Reviewed commit:** \`${head.slice(0, 10)}\``;
  assert.equal(isCleanReceipt(quoting), false, 'a finding that quotes the phrase');
  assert.equal(isCleanReceipt(`<!-- codex-review-receipt:v1 -->\n\n${quoting}`), false, 'a receipt whose text names a finding');
  assert.equal(isCleanReceipt("Codex Review: Didn't find any major issues. Breezy!\n\n**Reviewed commit:** `3871361bfb`"), false, 'no receipt marker');
  assert.equal(isCleanReceipt("<!-- codex-review-receipt:v1 -->\n\nCodex Review: Didn't find any major issues. Breezy!"), false, 'no reviewed commit');
  const quoted = latestBotSignal({ ...base, issueComments: [at(quoting)] });
  assert.deepEqual([quoted.kind, quoted.clean], ['comment', undefined], 'the quoting comment stays a finding');
  assert.equal(cardState(STATE_CARD_BODY(head, false)).code_review.has_unresolved_findings, false);
  assert.equal(cardState('<!-- codex-review-state:v1 {not json} -->'), null);
  const receipt = latestBotSignal({ ...base, issueComments: [at(RECEIPT_BODY(head))] });
  assert.deepEqual([receipt.kind, receipt.clean, receipt.commit_id], ['comment', true, head.slice(0, 10)]);
  // A comment in other words, bound to its commit by the card's state.
  const other = `Codex Review: here is what changed.\n\n**Reviewed commit:** \`${head.slice(0, 10)}\``;
  // The card is edited in place: it vouches for the comment once its last update is no earlier than the comment.
  const card = (unresolved, updated = 8, sha = head) => ({ ...at(STATE_CARD_BODY(sha, unresolved), 6, 2), updated_at: T(updated) });
  assert.equal(latestBotSignal({ ...base, issueComments: [card(false), at(other)] }).clean, true);
  assert.equal(latestBotSignal({ ...base, issueComments: [at(STATE_CARD_BODY(head, false), 6, 2), at(other)] }).clean, undefined, 'a card last updated before the comment it would vouch for');
  assert.equal(latestBotSignal({ ...base, issueComments: [card(false, 4), at(other)] }).clean, undefined, 'a card last updated before the round`s trigger');
  assert.equal(latestBotSignal({ ...base, issueComments: [card(true), at(other)] }).clean, undefined, 'unresolved findings on the card');
  assert.equal(latestBotSignal({ ...base, issueComments: [card(true), at(other)] }).holds_finding, true);
  assert.equal(latestBotSignal({ ...base, issueComments: [card(false), at(other)] }).holds_finding, undefined);
  assert.equal(latestBotSignal({ ...base, issueComments: [card(false, 8, '0123456789abcdef0123456789abcdef01234567'), at(other)] }).clean, undefined, 'the card is for another commit');
  assert.equal(latestBotSignal({ ...base, issueComments: [at('Codex Review: two findings below.')] }).clean, undefined, 'a comment that names findings');
  assert.equal(latestBotSignal({ ...base, issueComments: [at(STATE_CARD_BODY(head, false), 6, 2), at(QUOTA_BODY)] }).kind, 'quota_exhausted');
  assert.equal(latestBotSignal({ ...base, issueComments: [at(STATE_CARD_BODY(head, false), 6, 2), at(QUOTA_BODY)] }).clean, undefined, 'the quota notice is never clean');
});

// The bot's clean receipt as it posts one on every clean pass: its footer quotes the trigger, and its 👍 follows a few
// seconds later.
const FOOTED_RECEIPT = (sha) => `${RECEIPT_BODY(sha).replace('</details>', 'Comment "@codex review" to ask for another review.\n</details>')}`;

test('latestTrigger: the bot`s receipt quotes "@codex review" in its footer, and is never a trigger', () => {
  const head = 'cdc936e80c1f2a3b4c5d6e7f8091a2b3c4d5e6f7';
  const trigger = { body: `${REQUEST_COMMENT}\n\n<!-- pr-await-review: head=${head} -->`, created_at: T(2) };
  const answer = { id: 9, user: BOT, created_at: T(6), body: FOOTED_RECEIPT(head) };
  assert.ok(answer.body.toLowerCase().includes(REQUEST_COMMENT), 'the footer quotes the trigger');
  assert.equal(latestTrigger({ issueComments: [trigger, answer] }), T(2));
  assert.equal(latestTriggerHead({ issueComments: [trigger, answer] }), head);
  assert.equal(latestTrigger({ issueComments: [answer] }), null);
});

test('awaitReview: a 👍 just after a receipt naming an older commit never passes the new head, in either order', async () => {
  // The pull request this was learned on: the bot reviewed the previous head, the new head was pushed, and the receipt
  // and its 👍 landed after the push.
  const previous = '7c806f2c55aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const head = '4bc7ec01bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
  const trigger = (m) => ({ id: 1, user: { login: 'adrian' }, body: `${REQUEST_COMMENT}\n\n<!-- pr-await-review: head=${head} -->`, created_at: T(m) });
  const answer = (sha) => ({ id: 2, user: BOT, created_at: T(6), body: FOOTED_RECEIPT(sha) });
  const thumbsUp = { user: BOT, content: '+1', created_at: '2026-08-23T07:06:04Z' };
  const run = (issueComments) => awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: false, timeoutSec: 0, intervalSec: 60 },
    { forge: fakeForge([{ head, headCommittedAt: T(4), issueComments, reactions: [thumbsUp] }]), git: { pushedHead: () => null, behind: () => false }, ...clock() });
  // The trigger before the receipt: the receipt names the previous head, so the answer is stale.
  const stale = await run([trigger(5), answer(previous)]);
  assert.deepEqual([stale.status, stale.signal.kind, stale.signal.commit_id, stale.stale], ['timed_out', 'comment', previous.slice(0, 10), true]);
  assert.equal(stale.trigger_at, T(5), 'the receipt is not the trigger');
  // The trigger for the new head between the receipt and its 👍: the receipt is before the trigger, and the 👍 alone is no answer.
  const between = await run([answer(previous), { ...trigger(6), created_at: '2026-08-23T07:06:02Z' }]);
  assert.deepEqual([between.status, between.signal], ['timed_out', null]);
  // The read gave the 👍 but not the receipt, which landed between the two reads: still no answer.
  const missed = await run([trigger(5)]);
  assert.deepEqual([missed.status, missed.signal], ['timed_out', null]);
  const covered = await run([trigger(5), answer(head)]);
  assert.deepEqual([covered.status, covered.signal.commit_id, covered.stale], ['already_present', head.slice(0, 10), false]);
});

test('acknowledgement: a 👀 on the bot`s receipt, whose footer quotes "@codex review", is no acknowledgement of a trigger', () => {
  const head = 'cdc936e80c1f2a3b4c5d6e7f8091a2b3c4d5e6f7';
  const seen = { id: 9, user: BOT, created_at: T(6), body: FOOTED_RECEIPT(head), reactions: { eyes: 1 } };
  assert.equal(acknowledgement({ reactions: [], issueComments: [seen], reviewer: DEFAULT_REVIEWER, since: T(5) }), null);
  const trigger = { body: `${REQUEST_COMMENT}\n\n<!-- pr-await-review: head=${head} -->`, created_at: T(5), reactions: { eyes: 1 } };
  assert.deepEqual(acknowledgement({ reactions: [], issueComments: [trigger, seen], reviewer: DEFAULT_REVIEWER, since: T(5) }), { at: T(5), headSha: head });
});

test('latestBotSignal: the status card`s full commit, not the comment`s short one, is checked against the head', () => {
  const short = 'cdc936e80c';
  const head = `${short}${'1'.repeat(30)}`;
  const other = `${short}${'2'.repeat(30)}`;
  const comment = { id: 7, user: BOT, created_at: T(7), body: `Codex Review: here is what changed.\n\n**Reviewed commit:** \`${short}\`` };
  const card = (sha) => ({ id: 2, user: BOT, created_at: T(6), updated_at: T(8), body: STATE_CARD_BODY(sha, false) });
  const base = { reviews: [], reviewComments: [], reviewer: DEFAULT_REVIEWER, since: T(5) };
  const shared = latestBotSignal({ ...base, issueComments: [card(other), comment] });
  assert.deepEqual([shared.clean, shared.commit_id], [true, other], 'the card names the commit it reviewed in full');
  assert.equal(isStale(shared, head, T(1), head), true, 'a commit that only shares the short SHA is not the head');
  const own = latestBotSignal({ ...base, issueComments: [card(head), comment] });
  assert.deepEqual([own.clean, own.commit_id, isStale(own, head, T(1), head)], [true, head, false]);
  // A card that names its commit in fewer than 40 hex is no evidence of which commit it reviewed.
  const abbreviated = latestBotSignal({ ...base, issueComments: [card(short), comment] });
  assert.deepEqual([abbreviated.clean, abbreviated.commit_id], [undefined, short]);
});

// The pull request this was learned on: the bot's status card on the head still held its earlier finding, and the bot
// then posted a clean receipt of the head, which speaks only of that run's new findings.
test('latestBotSignal: a clean receipt beside a card of its commit that still holds a finding is open work, never clean', () => {
  const head = '3871361bfb9f6e701a03438b1e300b0e921b909b';
  const base = { reviews: [], reviewComments: [], reactions: [], reviewer: DEFAULT_REVIEWER, since: T(5) };
  const receipt = { id: 1, user: BOT, created_at: T(7), body: RECEIPT_BODY(head) };
  const card = (unresolved, any = unresolved, over = {}) => ({ id: 2, user: BOT, created_at: T(6), updated_at: T(8), body: STATE_CARD_BODY(head, unresolved, any), ...over });
  const signal = (...issueComments) => latestBotSignal({ ...base, issueComments });
  const held = signal(card(true), receipt);
  assert.deepEqual([held.kind, held.clean, held.holds_finding, held.commit_id], ['comment', undefined, true, head], 'both flags true');
  assert.deepEqual([signal(card(false, true), receipt).clean, signal(card(false, true), receipt).holds_finding], [undefined, true], 'has_any_findings alone');
  assert.deepEqual([signal(card(true, false), receipt).clean, signal(card(true, false), receipt).holds_finding], [undefined, true], 'has_unresolved_findings alone');
  const passed = signal(card(false), receipt);
  assert.deepEqual([passed.clean, passed.holds_finding, passed.commit_id], [true, undefined, head], 'both flags false');
  const alone = signal(receipt);
  assert.deepEqual([alone.clean, alone.holds_finding, alone.commit_id], [true, undefined, head.slice(0, 10)], 'a receipt with no card, as before');
  // A completed card that does not vouch for the receipt leaves the receipt to speak, as before: one last updated before
  // it, and one of another commit. A card still running is the next test's.
  assert.equal(signal(card(true, true, { updated_at: T(6) }), receipt).clean, true, 'a card last updated before the receipt');
  assert.equal(signal({ ...card(true), body: STATE_CARD_BODY('0123456789abcdef0123456789abcdef01234567', true) }, receipt).clean, true, 'a card of another commit');
});

// The pull request this was learned on: every finding was answered and both threads resolved, and the bot's card kept
// has_any_findings true, with has_unresolved_findings false, on each later head beside a clean receipt.
const threadBy = (login, resolved, id = 61) => ({ resolved, complete: true, comments: [{ id, body: 'finding', user: { login }, author_association: 'NONE' }] });
const BOT_NAME = DEFAULT_REVIEWER.replace('[bot]', '');

test('latestBotSignal: a clean receipt beside a card that only records an earlier finding is settled once every bot thread is resolved', () => {
  const head = '3871361bfb9f6e701a03438b1e300b0e921b909b';
  const earlier = 'c'.repeat(40);
  const receipt = { id: 1, user: BOT, created_at: T(7), body: RECEIPT_BODY(head) };
  const card = (unresolved, any) => ({ id: 2, user: BOT, created_at: T(6), updated_at: T(8), body: STATE_CARD_BODY(head, unresolved, any) });
  // The bot's earlier review and its inline comment, which starts thread 61; GraphQL names the bot without `[bot]`.
  const review = (commit) => ({ id: 5, user: BOT, submitted_at: T(2), commit_id: commit, state: 'COMMENTED' });
  const inline = { id: 61, user: BOT, pull_request_review_id: 5 };
  const read = ({ flags = [false, true], comment = receipt, commit = earlier, more = [], security = null, threads = () => [threadBy(BOT_NAME, true)] } = {}) => {
    const status = card(...flags);
    if (security) status.body = status.body.replace(/"security_review":\{[^}]*\}/u, security.text ?? `"security_review":${JSON.stringify(security)}`);
    const s = latestBotSignal({ reviews: [review(commit), ...more], reviewComments: [inline], reactions: [], reviewer: DEFAULT_REVIEWER, since: T(5), issueComments: [status, comment], threads });
    return [s.clean, s.settled_finding, s.holds_finding, s.threads_open];
  };
  const SETTLED = [true, true, undefined, undefined];
  const WAITS = [undefined, undefined, true, true];
  const HELD = [undefined, undefined, true, undefined];
  assert.deepEqual(read(), SETTLED);
  assert.deepEqual(read({ threads: () => [threadBy(BOT_NAME, true), threadBy('a-person', false, 70)] }), SETTLED, 'a person`s open thread is not the bot`s');
  const unsettled = [
    ['one bot thread open', () => [threadBy(BOT_NAME, true), threadBy(BOT_NAME, false, 62)]],
    ['the login with its suffix', () => [threadBy(BOT_NAME, true), threadBy(DEFAULT_REVIEWER, false, 62)]],
    ['an open thread whose opener is unknown', () => [threadBy(BOT_NAME, true), threadBy(null, false, 62)]],
    ['a thread read as nothing', () => [threadBy(BOT_NAME, true), null]],
    ['a list without the thread of a bot comment', () => []],
    ['a read that fails', () => { throw new Error('gh: HTTP 502'); }],
    ['a read that gives no list', () => null],
    ['no thread read at all', null],
  ];
  for (const [what, threads] of unsettled) assert.deepEqual(read({ threads }), WAITS, what);
  assert.deepEqual(read({ commit: head }), HELD, 'an inline comment on the head, its thread resolved');
  assert.deepEqual(read({ comment: { ...receipt, body: `Codex Review: one finding.\n\n**Reviewed commit:** \`${head.slice(0, 10)}\`` } }), HELD, 'an answer that is no clean receipt');
  const unread = () => assert.fail('the threads decide nothing here');
  // A review of the head by the bot, older than the receipt and with no inline comment: only an approval says nothing against it.
  const bodyOnly = (state, over = {}) => [{ id: 6, user: BOT, submitted_at: T(6), commit_id: head, state, ...over }];
  for (const state of ['COMMENTED', 'CHANGES_REQUESTED', 'DISMISSED']) assert.deepEqual(read({ more: bodyOnly(state), threads: unread }), HELD, state);
  assert.deepEqual(read({ more: bodyOnly('APPROVED') }), SETTLED, 'an approval');
  assert.deepEqual(read({ more: bodyOnly('CHANGES_REQUESTED', { commit_id: earlier }) }), SETTLED, 'of an earlier commit');
  assert.deepEqual(read({ more: bodyOnly('CHANGES_REQUESTED', { user: { login: 'a-person' } }) }), SETTLED, 'a person`s');
  // The card's security review: absent, null, all nulls (the fixture's), or completed with nothing unresolved settles.
  const secured = (over) => ({ commit_sha: head, has_any_findings: true, has_unresolved_findings: false, status: 'completed', ...over });
  for (const security of [{ text: '"other":1' }, { text: '"security_review":null' }, secured()]) assert.deepEqual(read({ security }), SETTLED, JSON.stringify(security));
  const openSecurity = [
    secured({ status: 'in_progress', has_any_findings: null, has_unresolved_findings: null }), secured({ status: 'in_progress' }),
    secured({ has_unresolved_findings: true }), secured({ has_unresolved_findings: null }), secured({ has_unresolved_findings: 'false' }), { text: '"security_review":"none"' },
  ];
  for (const security of openSecurity) assert.deepEqual(read({ security, threads: unread }), HELD, JSON.stringify(security));
  assert.deepEqual(read({ flags: [false, false], security: secured({ has_unresolved_findings: true }), threads: unread }), [true, undefined, undefined, undefined], 'both code review flags false: clean as before');
  // Without `has_any_findings` exactly true beside a boolean `has_unresolved_findings`, nothing settles, and the threads
  // are never read.
  for (const flags of [[true, false], [null, true], ['"false"', true], [false, null]]) assert.deepEqual(read({ flags, threads: unread }), HELD, JSON.stringify(flags));
  assert.deepEqual(read({ flags: [false, false], threads: unread }), [true, undefined, undefined, undefined], 'both flags false: clean as before');
});

// The pull request this was learned on: the bot's card of the head was last written with both flags true, beside its
// clean receipt of that head, and every bot thread was answered and resolved after it. Only a run of the bot rewrites
// the card, and the wait asks for one only on a new head, so the flag stayed true on an unchanged head.
test('latestBotSignal: a clean receipt beside a card written before its threads were resolved is settled by the resolved threads', () => {
  const head = 'a0f9c0021bf1e8d87d0b623a2a31bf5e4df6c97e';
  const earlier = 'e'.repeat(40);
  // The card, updated three seconds after the receipt, reads both flags true; the one bot thread was opened on an earlier head.
  const card = { id: 2, user: BOT, created_at: T(1), updated_at: T(8), body: STATE_CARD_BODY(head, true, true) };
  const receipt = { id: 1, user: BOT, created_at: T(7), body: RECEIPT_BODY(head) };
  const read = (threads, { reviews = [], reviewComments = [{ id: 61, user: BOT, pull_request_review_id: 5 }] } = {}) => {
    const s = latestBotSignal({ reviews: [{ id: 5, user: BOT, submitted_at: T(2), commit_id: earlier, state: 'COMMENTED' }, ...reviews], reviewComments, reactions: [], reviewer: DEFAULT_REVIEWER, since: T(5), issueComments: [card, receipt], threads });
    return [s.clean, s.settled_finding, s.holds_finding, s.threads_open, s.commit_id];
  };
  assert.deepEqual(read(() => [threadBy(BOT_NAME, true)]), [true, true, undefined, undefined, head], 'every bot thread resolved');
  // A bot thread still open holds the head, as do a read that fails and a list that leaves out a bot comment's thread.
  const WAITS = [undefined, undefined, true, true, head];
  assert.deepEqual(read(() => [threadBy(BOT_NAME, true), threadBy(BOT_NAME, false, 62)]), WAITS, 'one bot thread open');
  assert.deepEqual(read(() => [threadBy(BOT_NAME, false)]), WAITS, 'the only bot thread open');
  assert.deepEqual(read(() => { throw new Error('gh: HTTP 502'); }), WAITS, 'a read that fails');
  assert.deepEqual(read(() => [threadBy(BOT_NAME, true)], { reviewComments: [{ id: 61, user: BOT, pull_request_review_id: 5 }, { id: 63, user: BOT, pull_request_review_id: 5 }] }), WAITS, 'a bot comment with no thread in the list');
  // With the unresolved flag true, no resolved bot thread is no evidence the finding was answered: it may have lived only
  // in a review body, which opens no thread. Here the bot's one review has no inline comment, so that body holds the
  // head, and no thread is left to resolve (no `threads_open`).
  const BODY = [undefined, undefined, true, undefined, head];
  assert.deepEqual(read(() => [], { reviewComments: [] }), BODY, 'no thread at all');
  assert.deepEqual(read(() => [threadBy('adrian', true, 70), threadBy('adrian', false, 71)], { reviewComments: [] }), BODY, 'only human threads');
  // With no review of the bot's either, the empty list still proves nothing, and the threads are what hold it.
  const noReview = (threads) => latestBotSignal({ reviews: [], reviewComments: [], reactions: [], reviewer: DEFAULT_REVIEWER, since: T(5), issueComments: [card, receipt], threads });
  assert.deepEqual([noReview(() => []).holds_finding, noReview(() => []).threads_open, noReview(() => []).settled_finding], [true, true, undefined], 'no review and no thread');
  assert.deepEqual(read(() => [threadBy('adrian', false, 70), threadBy(BOT_NAME, true)]), [true, true, undefined, undefined, head], 'an open human thread beside a resolved bot thread');
  // A later review of an earlier head with its finding in its body alone opened no thread, so the resolved thread of the
  // first review does not answer it: the head is held, with no thread to resolve. An approval there holds nothing.
  const middle = (state) => ({ reviews: [{ id: 7, user: BOT, submitted_at: T(3), commit_id: 'd'.repeat(40), state }] });
  assert.deepEqual(read(() => [threadBy(BOT_NAME, true)], middle('COMMENTED')), [undefined, undefined, true, undefined, head], 'a body-only review after a resolved thread');
  assert.deepEqual(read(() => [threadBy(BOT_NAME, true)], middle('CHANGES_REQUESTED')), [undefined, undefined, true, undefined, head], 'a body-only request for changes');
  assert.deepEqual(read(() => [threadBy(BOT_NAME, true)], middle('APPROVED')), [true, true, undefined, undefined, head], 'an approval of an earlier head');
  // A dismissed review of an earlier head stays in the history through every push, so it clears the body-only check: with
  // its thread resolved it holds nothing, though an open thread of it would still hold with threads_open. One of the head
  // is an objection, as the dismissal case of the settled-answer test reads.
  assert.deepEqual(read(() => [threadBy(BOT_NAME, true)], middle('DISMISSED')), [true, true, undefined, undefined, head], 'a dismissed review of an earlier head');
  // A review of the head by the bot with an inline comment is a finding of this run, whatever its thread says.
  const onHead = { reviews: [{ id: 6, user: BOT, submitted_at: T(6), commit_id: head, state: 'COMMENTED' }], reviewComments: [{ id: 61, user: BOT, pull_request_review_id: 5 }, { id: 64, user: BOT, pull_request_review_id: 6 }] };
  assert.deepEqual(read(() => [threadBy(BOT_NAME, true), threadBy(BOT_NAME, true, 64)], onHead), [undefined, undefined, true, undefined, head], 'an inline comment on the head, its thread resolved');
});

test('awaitReview: a card written before the bot`s threads were resolved no longer holds an unchanged head once they are, and asks the bot nothing', async () => {
  const head = 'a0f9c0021bf1e8d87d0b623a2a31bf5e4df6c97e';
  const trigger = { id: 1, user: { login: 'adrian' }, created_at: T(5), body: `${REQUEST_COMMENT}\n\n<!-- pr-await-review: head=${head} -->` };
  const issueComments = [trigger, { id: 3, user: BOT, created_at: T(7), body: RECEIPT_BODY(head) }, { id: 2, user: BOT, created_at: T(1), updated_at: T(8), body: STATE_CARD_BODY(head, true, true) }];
  const run = async (resolved) => {
    const forge = { ...fakeForge([{ head, headCommittedAt: T(4), issueComments }]), findingThreads: () => [threadBy(BOT_NAME, resolved)] };
    const r = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: true, timeoutSec: 0, intervalSec: 60 }, { forge, git: { pushedHead: () => null, behind: () => false }, ...clock() });
    return [r.status, forge.posts.length, r.signal.clean, r.signal.settled_finding, r.signal.holds_finding];
  };
  assert.deepEqual(await run(true), ['already_present', 0, true, true, undefined]);
  assert.deepEqual(await run(false), ['already_present', 0, undefined, undefined, true], 'an open bot thread still holds it');
});

test('awaitReview reads the bot`s threads through the forge, and settles nothing when that read fails', async () => {
  const head = '3871361bfb9f6e701a03438b1e300b0e921b909b';
  const trigger = { id: 1, user: { login: 'adrian' }, created_at: T(5), body: `${REQUEST_COMMENT}\n\n<!-- pr-await-review: head=${head} -->` };
  const issueComments = [trigger, { id: 3, user: BOT, created_at: T(7), body: RECEIPT_BODY(head) }, { id: 2, user: BOT, created_at: T(1), updated_at: T(8), body: STATE_CARD_BODY(head, false, true) }];
  const run = async (findingThreads) => {
    const forge = { ...fakeForge([{ head, headCommittedAt: T(4), issueComments }]), findingThreads };
    const r = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: true, timeoutSec: 0, intervalSec: 60 }, { forge, git: { pushedHead: () => null, behind: () => false }, ...clock() });
    return [r.status, forge.posts.length, r.signal.settled_finding, r.signal.holds_finding];
  };
  const asked = [];
  assert.deepEqual(await run((...args) => (asked.push(args), [threadBy(BOT_NAME, true)])), ['already_present', 0, true, undefined]);
  assert.deepEqual(asked, [['acme/notes', '42']], 'one read, of every thread');
  assert.deepEqual(await run(() => { throw new Error('gh: HTTP 502'); }), ['already_present', 0, undefined, true]);
});

// The status card while its code review runs: the bot edits it to running when it starts, posts its receipt, and edits
// the card to completed seconds later, so a read between the two sees the receipt beside a running card.
const RUNNING_STATE_CARD = (sha) => STATE_CARD_BODY(sha, false).replace('"status":"completed"', '"status":"in_progress"');

test('latestBotSignal: a clean receipt while the card still runs a review is no answer yet; a receipt with no card is', () => {
  const head = '3871361bfb9f6e701a03438b1e300b0e921b909b';
  const other = '0123456789abcdef0123456789abcdef01234567';
  const base = { reviews: [], reviewComments: [], reactions: [], reviewer: DEFAULT_REVIEWER, since: T(5) };
  const receipt = { id: 1, user: BOT, created_at: T(7), body: RECEIPT_BODY(head) };
  const running = (sha, updated) => ({ id: 2, user: BOT, created_at: T(1), updated_at: T(updated), body: RUNNING_STATE_CARD(sha) });
  const signal = (...issueComments) => latestBotSignal({ ...base, issueComments });
  const named = signal(running(head, 6), receipt);
  assert.deepEqual([named.clean, named.card_pending, named.holds_finding], [undefined, true, undefined], 'running for the receipt`s commit');
  assert.equal(signal(running(head, 3), receipt).card_pending, true, 'named for the commit, last updated before the trigger');
  assert.equal(signal(running(other, 6), receipt).card_pending, true, 'running since the trigger, for another commit');
  const old = signal(running(other, 3), receipt);
  assert.deepEqual([old.clean, old.card_pending], [true, undefined], 'running for another commit since before the trigger');
  const alone = signal(receipt);
  assert.deepEqual([alone.clean, alone.card_pending], [true, undefined], 'no card at all: as before');
  assert.equal(signal({ ...running(head, 6), body: RUNNING_CARD_BODY }, receipt).clean, true, 'a card with no machine state says nothing');
  // Only a clean receipt waits: a comment that names findings is open work at once.
  const finding = { ...receipt, body: `Codex Review: one finding.\n\n**Reviewed commit:** \`${head.slice(0, 10)}\`` };
  assert.deepEqual([signal(running(head, 6), finding).clean, signal(running(head, 6), finding).card_pending], [undefined, undefined]);
});

test('awaitReview: a receipt beside a running card waits for the card, and reads it once it completes', async () => {
  const head = '3871361bfb9f6e701a03438b1e300b0e921b909b';
  const trigger = { id: 1, user: { login: 'adrian' }, created_at: T(5), body: `${REQUEST_COMMENT}\n\n<!-- pr-await-review: head=${head} -->` };
  const receipt = { id: 3, user: BOT, created_at: T(7), body: RECEIPT_BODY(head) };
  const running = { id: 2, user: BOT, created_at: T(1), updated_at: T(6), body: RUNNING_STATE_CARD(head) };
  const done = (flag) => ({ ...running, updated_at: T(11), body: STATE_CARD_BODY(head, flag) });
  const run = async (frames, timeoutSec = 120) => {
    const forge = fakeForge(frames.map((issueComments) => ({ head, headCommittedAt: T(4), issueComments })));
    const c = clock();
    const sleep = async (sec) => { await c.sleep(sec); forge.advance(); };
    return awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request: false, timeoutSec, intervalSec: 60 }, { forge, git: { pushedHead: () => null, behind: () => false }, now: c.now, sleep });
  };
  const held = await run([[trigger, running, receipt], [trigger, done(true), receipt]]);
  assert.deepEqual([held.status, held.signal.clean, held.signal.holds_finding], ['received', undefined, true], 'the card completed holding a finding');
  const passed = await run([[trigger, running, receipt], [trigger, done(false), receipt]]);
  assert.deepEqual([passed.status, passed.signal.clean], ['received', true], 'the card completed with both flags false');
  const waiting = await run([[trigger, running, receipt]], 60);
  assert.deepEqual([waiting.status, waiting.signal.card_pending, waiting.retry_recommended], ['timed_out', true, true], 'the card never completed');
  const alone = await run([[trigger, receipt]], 0);
  assert.deepEqual([alone.status, alone.signal.clean], ['already_present', true], 'a receipt with no card: as before');
});

test('awaitReview --request: an answer for the head that holds a finding is that head`s answer, and nothing more is posted for it', async () => {
  const head = '3871361bfb9f6e701a03438b1e300b0e921b909b';
  const trigger = { id: 1, user: { login: 'adrian' }, created_at: T(5), body: `${REQUEST_COMMENT}\n\n<!-- pr-await-review: head=${head} -->` };
  const answer = [trigger, { id: 3, user: BOT, created_at: T(7), body: RECEIPT_BODY(head) }, { id: 2, user: BOT, created_at: T(1), updated_at: T(8), body: STATE_CARD_BODY(head, true) }];
  for (const request of [true, false]) {
    const forge = fakeForge([{ head, headCommittedAt: T(4), issueComments: answer }]);
    const r = await awaitReview({ pr: '42', repo: null, reviewer: DEFAULT_REVIEWER, request, timeoutSec: 0, intervalSec: 60 }, { forge, git: { pushedHead: () => null, behind: () => false }, ...clock() });
    assert.deepEqual([r.status, r.requested, forge.posts.length, r.signal.clean, r.signal.holds_finding], ['already_present', false, 0, undefined, true], `request: ${request}`);
  }
});
