// `aidrian pr await-review`: wait, deterministically, for the Codex review bot (config.json `github.reviewer`) to finish
// with a pull request, then report what it left behind. The bot reviews once per "@codex review" comment, 5 to 25
// minutes later; with Codex's automatic reviews off, as docs/config.md (`github.reviewer`) says to set them, opening a
// pull request or marking it ready triggers nothing, and with them on, each is one more review and round; a later
// push is not re-reviewed; and a
// clean pass is no review: the bot posts its receipt, a comment naming the commit it reviewed, then adds a 👍 to the pull
// request a few seconds later. The 👍 names no commit and may land after a push, so it is never the signal; the receipt
// is. A prose rule cannot hold that, so this command does:
//
//   1. Resolve the pull request (argument, URL, or current branch) and its head commit.
//   2. Find the latest trigger: the last "@codex review" comment.
//   3. Find the latest bot signal after it: a review (its commit and line-comment count) or a bot comment.
//      A 👀 (on the pull request, or on the trigger comment, where the bot puts it) means the bot started; it is
//      reported as `acknowledged_at`, never as a finished signal. The usage-limit notice ends the wait as
//      `blocked_quota`; the review-summary status card is never a signal.
//   4. With --request: when there is no signal, or it covers an older commit than head, post "@codex review" once,
//      recording the head it asks about, unless a 👀 already acknowledges a trigger for this head.
//   5. Poll until a signal covers the current head or the timeout ends. Head is re-read on every poll; with
//      --request the bot is asked once per new head.
//   7. GitHub can report the old head for minutes after a push. When the checkout tracks the pull request's branch in
//      its repository, the head it waits for is that upstream commit (or --head <sha>): while GitHub reports an
//      ancestor of it, nothing counts as covered and nothing is posted, so a review of the previous head never answers
//      for the push.
//   0. With --request and config.json `github.reviewGate` on: post nothing and end with `review_required` until a review
//      is on record (lib/review-gate.mjs), and put the record's marker in the request.
//   6. With --request: at --max-rounds bot reviews (config.json `github.maxReviewRounds`) post nothing and end with
//      `round_limit`; a long run of rounds is a design problem more review will not fix. Raising --max-rounds past
//      the config value is the Human's call: it needs ROUNDS_OVERRIDE, set on the Human's word (roundCapProblem), whatever
//      reviews the pull request. A raised limit is recorded in the request comment. A run that gives --max-rounds uses
//      exactly that count, plus the extra rounds still valid, so an approved raise never runs past what was approved.
//      Only a run under the Human's own override with no --max-rounds keeps the highest recorded cap
//      (`keepsRecordedCap`). Otherwise the cap the run was given (the base branch's, plus the extra rounds still valid)
//      is the cap: a marker an extra round wrote never brings back a grant revoked since.
//
//   8. At that cap, with config.json `github.extraRounds` other than "off" on the base branch: the check at the cap
//      (lib/review/extension.mjs) reads the bot's rounds and may end with `extension_check` (a judge to dispatch) or
//      `extension_ask` (the Human to ask) instead of `round_limit`. Each round it grants raises the cap by one. Under full
//      autonomy, a head the bot never reviewed gets one closing round where the cap would stop, asked for in the same run.
//
// stdout: one JSON object. Exit 0 received | already_present | no_reviewer, 2 timed_out (re-run once without --request
// when `retry_recommended` is true), 3 blocked_quota, 4 round_limit, 5 review_required, 10 extension_check,
// 11 extension_ask, 1 error. Read-only except the
// --request comment and,
// at round_limit when the bot's last answer was not clean, a lesson in the local lesson inbox (lib/lesson-signals.mjs). With no review bot (config.json
// `github.reviewer` null or "none", or `--reviewer none`) it ends at once as `no_reviewer`: it runs no gh, posts nothing,
// and waits for nothing.
// The default timeout is 840 s: a foreground Claude Code Bash call stops at 900 s, gh calls included.

import { DEFAULTS as CONFIG_DEFAULTS, NO_REVIEWER } from './config.mjs';
import { forgeFor, isTrustedCommenter, ownComment } from './forges/index.mjs';
import { isObject } from './fs.mjs';
import { runGit } from './git.mjs';
import { sessionIdentity } from './hosts/index.mjs';
import { repoFlag } from './remotes.mjs';
import { cardState, isReviewSummaryCard, recordsEarlierOnly, REVIEW_SUMMARY_CARD_MARKER, sameBot } from './review/bot-card.mjs';
import { holdToBase } from './review/in-force.mjs';
import { remoteNamesOnly } from './review/pushed.mjs';
import { RECEIPT_MARKER, REQUEST_COMMENT, REQUEST_INSTRUCTIONS, REQUEST_TEXT } from './review/request-text.mjs';

export { RECEIPT_MARKER };

export const DEFAULT_REVIEWER = CONFIG_DEFAULTS.github.reviewer;
// The statuses that carry the bot's answer for the head: one that arrived during the wait, or one already there.
export const ANSWERED = new Set(['received', 'already_present']);
export const DEFAULTS = Object.freeze({ timeoutSec: 840, intervalSec: 60, maxRounds: CONFIG_DEFAULTS.github.maxReviewRounds });

// The request's text: review/request-text.mjs, which the local review's prompt also reads (review/reviewers.mjs).
export { REQUEST_COMMENT, REQUEST_INSTRUCTIONS };

// A limit above the default, recorded in the request comment that used it.
export const MAX_ROUNDS_PATTERN = /<!--\s*pr-await-review:\s*max-rounds=(\d+)\s*-->/i;

// The highest limit an earlier request on the pull request recorded, or null. Only a request counts, so quoting the
// marker in prose raises nothing, and only one `own(comment)` accepts: anyone can post a request with a marker, so the
// wait passes forges/index.mjs ownComment, a member's or the session's own account's. Without `own`, only a member's
// counts. `own` runs only on a request that holds a marker, so a wait whose marked requests are all members' reads no
// login.
export const recordedMaxRounds = (issueComments, own = isTrustedCommenter) =>
  (issueComments ?? []).reduce((best, c) => {
    const body = typeof c?.body === 'string' ? c.body : '';
    if (!body.trimStart().toLowerCase().startsWith(REQUEST_COMMENT)) return best;
    const n = Number(body.match(MAX_ROUNDS_PATTERN)?.[1]);
    return Number.isInteger(n) && n > (best ?? 0) && own(c) ? n : best;
  }, null);

// The bot's reviews on the pull request: one per round that reported findings.
export const codexRounds = (reviews, reviewer) => (reviews ?? []).filter((r) => r?.user?.login === reviewer).length;

// The head SHA a trigger was posted for, recorded as an HTML comment: GitHub renders nothing, and the body still opens
// with the exact phrase the bot matches. A 👀 names no commit, and a commit made before the bot acknowledged the
// previous trigger but pushed after it was never seen, so the acknowledgement covers exactly the recorded SHA.
// The pattern accepts short hex so fixtures stay readable; this command always writes the full SHA.
export const TRIGGER_HEAD_PATTERN = /<!--\s*pr-await-review:\s*head=([0-9a-f]{3,40})\s*-->/i;
export const triggerHeadSha = (body) => (typeof body === 'string' ? body.match(TRIGGER_HEAD_PATTERN)?.[1] ?? null : null);
export const requestCommentBody = (headSha, maxRounds = DEFAULTS.maxRounds, reviewMarker = null) => {
  const request = REQUEST_TEXT;
  const marked = headSha ? `${request}\n\n<!-- pr-await-review: head=${headSha} -->` : request;
  const rounds = maxRounds > DEFAULTS.maxRounds ? `${marked}\n<!-- pr-await-review: max-rounds=${maxRounds} -->` : marked;
  return reviewMarker ? `${rounds}\n${reviewMarker}` : rounds;
};

// The bot's out-of-credits reply: an ordinary comment, by the same author, that names the condition.
export const QUOTA_NOTICE_PATTERN = /codex usage limits?/i;
export const isQuotaNotice = (body) => typeof body === 'string' && QUOTA_NOTICE_PATTERN.test(body);

// The bot's notice that its run failed on its side: "Codex Review: Something went wrong. Try again later by commenting
// “@codex review”.", with the error below it. Matched on its lead, after the receipt marker when it has one, so a
// comment that quotes the phrase is no failure. It is no answer, and its help text, which quotes the trigger, is no
// request: the wait goes on as if the bot had not answered, and ends `timed_out` as a run with no answer does.
const FAILURE_LEAD = /^Codex Review: Something went wrong\b/u;
export const isFailureNotice = (body) => {
  if (typeof body !== 'string' || isQuotaNotice(body)) return false;
  const text = body.trimStart();
  return FAILURE_LEAD.test(text.startsWith(RECEIPT_MARKER) ? text.slice(RECEIPT_MARKER.length).trimStart() : text);
};

// The bot's review-summary status card and its machine state (review/bot-card.mjs).
export { cardState, isReviewSummaryCard, REVIEW_SUMMARY_CARD_MARKER };

// The bot's clean answer, its receipt: a conversation comment it posts before its 👍, matched on its layout, never on
// its words anywhere: it opens with the receipt marker, the text after it opens with "Codex Review: Didn't find any
// major issues", and it names the reviewed commit. A comment that only quotes the phrase, such as a finding about a
// screen that shows it, is never clean.
const isReceipt = (body) => typeof body === 'string' && body.trimStart().startsWith(RECEIPT_MARKER);
const CLEAN_RECEIPT_LEAD = /^Codex Review: Didn['’]t find any major issues\b/u;
export const isCleanReceipt = (body) => {
  if (typeof body !== 'string' || isQuotaNotice(body)) return false;
  const text = body.trimStart();
  if (!text.startsWith(RECEIPT_MARKER)) return false;
  const rest = text.slice(RECEIPT_MARKER.length).trimStart();
  return CLEAN_RECEIPT_LEAD.test(rest) && reviewedCommit(rest) !== null;
};


// The completed code review the reviewer's newest status card records for `commit`, or null, as it is for a card that
// names its commit in fewer than 40 hex. The card vouches for `comment` only when it was last updated at or after
// `since` and no earlier than that comment: a card left from an earlier round, or one that has not caught up with the
// comment, says nothing of it. Its full SHA, not the comment's short one, is what the head is checked against.
const newestCard = (issueComments, reviewer) => issueComments
  .filter((c) => c.user?.login === reviewer && isReviewSummaryCard(c.body))
  .sort((a, b) => ms(b.updated_at ?? b.created_at) - ms(a.updated_at ?? a.created_at))[0];
const FULL_SHA = /^[0-9a-f]{40}$/iu;
const vouchingReview = (issueComments, reviewer, commit, comment, since) => {
  if (!commit) return null;
  const card = newestCard(issueComments, reviewer);
  const updated = ms(card?.updated_at ?? card?.created_at);
  if (!Number.isFinite(updated) || (since && !(updated >= ms(since))) || !(updated >= ms(comment?.created_at))) return null;
  const review = cardState(card?.body)?.code_review;
  const vouches = review?.status === 'completed' && typeof review.commit_sha === 'string'
    && FULL_SHA.test(review.commit_sha) && sameCommit(review.commit_sha, commit);
  return vouches ? review : null;
};

// Whether the reviewer's newest status card says a code review is still running that a receipt of `commit` may yet be
// judged by: a review not yet completed, named for that full commit or last updated at or after the trigger `since`.
// The card's completed edit lands after the receipt, so until it does, a receipt is no answer: the card may still say
// a finding stands. A card with no code review state says nothing either way.
const cardRunning = (issueComments, reviewer, commit, since) => {
  const card = newestCard(issueComments, reviewer);
  const review = cardState(card?.body)?.code_review;
  if (typeof review?.status !== 'string' || review.status === 'completed') return false;
  const named = typeof review.commit_sha === 'string' && FULL_SHA.test(review.commit_sha) && Boolean(commit) && sameCommit(review.commit_sha, commit);
  return named || (Boolean(since) && ms(card.updated_at ?? card.created_at) >= ms(since));
};

// Whether a card's code review still holds a finding of the bot's own: either flag not false. A clean receipt speaks of
// that run's new findings alone, so beside such a card it is no pass by itself. Merge trust stops here
// (review/merge-trust.mjs botProblem); the review loop also settles a card that records a finding, once every thread
// of the bot's is resolved (latestBotSignal).
const holdsFinding = (review) => review.has_any_findings !== false || review.has_unresolved_findings !== false;

// Whether the threads may settle a card's finding: `has_any_findings` true beside a `has_unresolved_findings` that is
// true or false. The card is written when the bot's run ends, so a thread resolved after it leaves the unresolved flag
// true on an unchanged head until the next run, which only a new head asks for; the live threads are read over that
// flag, and only when at least one of them is the bot's and resolved (threadsResolved `proven`). Any other value, a
// missing one included, settles nothing.
const recordsFinding = (review) => recordsEarlierOnly(review) || (review?.has_any_findings === true && review.has_unresolved_findings === true);

// Whether a card's security review leaves the bot nothing to answer: the card has none, holds only nulls for it, or says it
// completed with nothing unresolved. One that still runs, or in any other shape, may hold a finding. Merge trust reads the
// code review alone.
const securityDone = (review) => review === undefined || review === null || (isObject(review)
  && (Object.values(review).every((value) => value === null) || (review.status === 'completed' && review.has_unresolved_findings === false)));

// The top-level inline comments of one review, as the bot history counts them (review/extension.mjs botRounds): a reply
// is no finding.
const inlineOf = (reviewComments, review) => reviewComments.filter((c) => c.pull_request_review_id === review.id && !c.in_reply_to_id);

// Whether every review thread the reviewer opened is resolved, by `threads()`, the forge's findingThreads of the whole
// pull request. A read that fails, a list without the thread of one of the reviewer's own comments, and an open thread
// whose opener is unknown all answer no. With `proven`, at least one thread the reviewer opened must also be resolved: an
// empty list, or one of other people's threads alone, shows nothing of the bot's was answered, so it cannot read over a
// card that still says its finding is unresolved (one that lived only in a review body opened no thread).
const threadsResolved = (threads, reviewComments, reviewer, proven = false) => {
  let list = null;
  try {
    list = threads?.();
  } catch {}
  if (!Array.isArray(list)) return false;
  const roots = new Set(list.map((thread) => thread?.comments?.[0]?.id));
  const whole = reviewComments.every((c) => c.in_reply_to_id || !sameBot(c.user?.login, reviewer) || roots.has(c.id));
  const byAnother = (thread) => {
    const opener = thread?.comments?.[0]?.user?.login;
    return typeof opener === 'string' && !sameBot(opener, reviewer);
  };
  const byReviewer = (thread) => sameBot(thread?.comments?.[0]?.user?.login, reviewer);
  return whole && list.every((thread) => thread?.resolved === true || byAnother(thread))
    && (!proven || list.some((thread) => thread?.resolved === true && byReviewer(thread)));
};

// Process exit code for a terminal status.
export const exitCodeFor = (status) => {
  if (status === 'timed_out') return 2;
  if (status === 'blocked_quota') return 3;
  if (status === 'round_limit') return 4;
  if (status === 'review_required') return 5;
  if (status === 'extension_check') return 10;
  if (status === 'extension_ask') return 11;
  return 0;
};

// The variable that lets --max-rounds go past config.json `github.maxReviewRounds`: more rounds is a decision the cap
// exists to hand back. The Human sets it in their own shell, or an agent sets it inline on the one command the Human
// approved, by an AskUserQuestion answer, a typed TYPED_GRANT_FORM, or the Human's own run of SHELL_GRANT_FORM in the
// session's prompt (lib/rules/github/review-rounds.mjs); on no other ground.
export const ROUNDS_OVERRIDE = 'AIDRIAN_ALLOW_EXTRA_ROUNDS';

// The line the Human types at the prompt to approve that command for every --max-rounds up to <N>.
export const TYPED_GRANT_FORM = 'grant up to <N> review rounds on <owner>/<name>#<PR>';

// The raise the Human runs in the session's own prompt (`!`), which, besides that one run, approves the same command for
// every --max-rounds up to <N>, as the typed grant does: a round takes several calls. `step` is the command that counts
// the rounds to raise: `aidrian pr review <PR>`, with `--with-bot` when the step runs the bot, or
// `aidrian pr await-review <PR> --request` for the bot's rounds alone. Each counts its own, so the other raises the wrong cap.
export const shellGrantForm = (step = 'aidrian pr review <PR>') => `${ROUNDS_OVERRIDE}=1 ${step} --max-rounds <N> --repo <owner>/<name>`;
export const SHELL_GRANT_FORM = shellGrantForm();

// Whether a run keeps the highest cap an earlier request recorded: only under the Human's override, and only when the
// run gives no --max-rounds (`explicitMaxRounds`). A raise approved at --max-rounds <N> runs at exactly <N>.
export const keepsRecordedCap = (env, explicitMaxRounds) => env[ROUNDS_OVERRIDE] === '1' && !explicitMaxRounds;

// Why `maxRounds` may not run, or null: a cap above the project's `cap` without ROUNDS_OVERRIDE in `env`. It judges the
// command's own flag, so it holds for any reviewer the command waits on; a lower cap always runs. `step` is the command
// that hit the cap, without its flags (shellGrantForm), for the raise the Human may run, or null for a command that is no
// raise the Human can approve (lib/rules/github/review-rounds.mjs raiseForm), such as a wait that requests nothing or
// one with a `--reviewer` or `--head`. That one is handed to the Human as it is, since no answer, typed grant, or run
// lets an agent set the override on it.
export function roundCapProblem(maxRounds, cap, env = process.env, step) {
  if (maxRounds <= cap || env[ROUNDS_OVERRIDE] === '1') return null;
  const past = `--max-rounds ${maxRounds} goes past config.json github.maxReviewRounds (${cap}). More review rounds are the Human's decision`;
  if (step === null) {
    return `${past}, and no answer or typed grant lets an agent set ${ROUNDS_OVERRIDE} on this command, whose form ` +
      `is no raise an answer can approve: stop and report the cap to the Human, who may run this exact command with \`${ROUNDS_OVERRIDE}=1\` in their own shell.`;
  }
  return `${past}: stop and ask them with AskUserQuestion to raise the cap, redesign, or stop, naming the pull request and --max-rounds ${maxRounds}. ` +
    `On "Approve", or on the Human's typed \`${TYPED_GRANT_FORM}\`, or after the Human ran \`${shellGrantForm(step)}\` with \`!\` in this session's prompt, ` +
    `${ROUNDS_OVERRIDE}=1 goes inline on this exact command; an agent sets it on no other ground.`;
}

// A pull request number as the commands read it: its digits without leading zeros, so `037` and `37` are one pull
// request, or null for anything but digits.
export const prNumber = (text) => (typeof text === 'string' && /^\d+$/u.test(text) ? text.replace(/^0+(?=\d)/u, '') : null);

// `defaults` carries config.json `github.reviewer` and `github.maxReviewRounds`; flags win.
export const parseArgs = (argv, defaults = {}) => {
  const out = { pr: null, repo: null, head: null, request: false, ...DEFAULTS, reviewer: DEFAULT_REVIEWER, ...defaults };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => {
      i += 1;
      if (i >= argv.length) throw new Error(`${a} needs a value`);
      return argv[i];
    };
    if (a === '--repo') out.repo = next();
    else if (a === '--reviewer') out.reviewer = next();
    else if (a === '--request') out.request = true;
    else if (a === '--timeout-sec') out.timeoutSec = Number(next());
    else if (a === '--interval-sec') out.intervalSec = Number(next());
    else if (a === '--max-rounds') out.maxRounds = Number(next());
    else if (a === '--pr') out.pr = next();
    else if (a === '--head') out.head = next();
    else if (a.startsWith('--')) throw new Error(`unknown argument: ${a}`);
    else if (out.pr === null) out.pr = a;
    else throw new Error(`unexpected argument: ${a}`);
  }
  if (!Number.isFinite(out.timeoutSec) || out.timeoutSec < 0) throw new Error('--timeout-sec must be >= 0');
  if (!Number.isFinite(out.intervalSec) || out.intervalSec < 5) throw new Error('--interval-sec must be >= 5');
  if (!Number.isInteger(out.maxRounds) || out.maxRounds < 1) throw new Error('--max-rounds must be an integer >= 1');
  if (out.head !== null && !/^[0-9a-f]{7,40}$/iu.test(out.head)) throw new Error('--head must be a commit SHA');
  const m = typeof out.pr === 'string' && out.pr.match(/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/);
  if (m) {
    out.repo = out.repo ?? m[1];
    out.pr = m[2];
  }
  if (typeof out.pr === 'string') out.pr = out.pr.replace(/^#/, '');
  if (out.reviewer === NO_REVIEWER) out.reviewer = null;
  return out;
};

const ms = (iso) => (iso ? new Date(iso).getTime() : NaN);
const latest = (...isos) => isos.filter((x) => Number.isFinite(ms(x))).sort((a, b) => ms(b) - ms(a))[0] ?? null;

// The boundary a trigger this run just posted is dated against: the created comment's own server timestamp. A local
// clock read after the POST is later than that timestamp (GitHub truncates it to the second), which hid the run's own
// trigger from its acknowledgement. Null when the response has none; the caller then uses a pre-POST instant.
export const postedTriggerInstant = (posted) =>
  (typeof posted?.created_at === 'string' && Number.isFinite(ms(posted.created_at)) ? posted.created_at : null);

// The pre-POST fallback boundary, floored to the second, as GitHub floors `created_at`.
export const flooredInstant = (epochMs) => new Date(Math.floor(epochMs / 1000) * 1000).toISOString();

// A trigger: an "@codex review" comment, ours or a person's. The status card, the bot's receipt, and its failure notice
// quote the phrase in their help text, so none is ever one. An automatic review, on opening a pull request or marking it ready, has
// no trigger comment: the bot's automatic reviews are meant to be off (docs/config.md `github.reviewer`).
const isTrigger = (body) => typeof body === 'string' && !isReviewSummaryCard(body) && !isReceipt(body) && !isFailureNotice(body) && body.toLowerCase().includes(REQUEST_COMMENT);

// The latest trigger: the last trigger comment.
const latestTriggerComment = ({ issueComments }) => {
  const requests = issueComments.filter((c) => isTrigger(c.body));
  const at = latest(...requests.map((c) => c.created_at));
  return requests.find((c) => c.created_at === at) ?? null;
};

// The latest trigger's instant, and the head it recorded (null for a hand-typed trigger).
export const latestTrigger = (input) => latestTriggerComment(input)?.created_at ?? null;
export const latestTriggerHead = (input) => triggerHeadSha(latestTriggerComment(input)?.body);

// The bot names the commit it reviewed in its answer: `**Reviewed commit:** \`cdc936e80c\``, a short SHA.
export const REVIEWED_COMMIT_PATTERN = /Reviewed commit:\**\s*`([0-9a-f]{7,40})`/i;
export const reviewedCommit = (body) => (typeof body === 'string' ? body.match(REVIEWED_COMMIT_PATTERN)?.[1] ?? null : null);

// Latest bot signal at or after `since`: a review (with commit) or a bot comment, such as the receipt of a clean pass;
// a comment's `commit_id` is the short SHA its "Reviewed commit" line names, or the full one of the status card that
// vouches for it, or null. A 👍 is never a signal: it names no commit, the receipt it follows is the answer, and one
// alone may belong to an earlier head's review whose receipt came before the trigger, or whose receipt this read
// missed. The usage-limit notice is classified `quota_exhausted` here and the status card dropped, so no caller can
// mistake either for feedback; a card whose run failed is dropped with it. The failure notice is no signal at all.
// `threads` reads the pull request's review threads, and runs only when they decide the answer.
export const latestBotSignal = ({ reviews, reviewComments, issueComments = [], reviewer, since, threads = null }) => {
  const after = (iso) => Number.isFinite(ms(iso)) && (!since || ms(iso) >= ms(since));
  const review = reviews
    .filter((r) => r.user?.login === reviewer && after(r.submitted_at))
    .sort((a, b) => ms(b.submitted_at) - ms(a.submitted_at))[0] ?? null;
  // A comment that names no reviewed commit counts only as the answer to a trigger: with none, it is the summary of a
  // separate Codex task (it can be posted after a push while describing an older head), not a review of this one.
  const comment = issueComments
    .filter(
      (c) =>
        c.user?.login === reviewer &&
        !isReviewSummaryCard(c.body) &&
        !isFailureNotice(c.body) &&
        after(c.created_at) &&
        (since || reviewedCommit(c.body) || isQuotaNotice(c.body)),
    )
    .sort((a, b) => ms(b.created_at) - ms(a.created_at))[0] ?? null;
  const newest = [
    review && { kind: 'review', at: review.submitted_at },
    comment && { kind: 'comment', at: comment.created_at },
  ].filter(Boolean).sort((a, b) => ms(b.at) - ms(a.at))[0] ?? null;
  if (!newest) return null;
  if (newest.kind === 'review') {
    const lineComments = inlineOf(reviewComments, review).length;
    return { kind: 'review', at: review.submitted_at, review_id: review.id, commit_id: review.commit_id, state: review.state, line_comments: lineComments };
  }
  const kind = isQuotaNotice(comment.body) ? 'quota_exhausted' : 'comment';
  const commit = reviewedCommit(comment.body);
  // `clean`: the status card that vouches for the comment's commit says its review completed with both flags false, or,
  // with no such card, the comment is the clean receipt. `holds_finding`: that card still holds a finding of the bot's
  // own, so a receipt beside it is open review work (the bot's earlier threads still stand).
  // `settled_finding`, with `clean`: the card records a finding (recordsFinding) and holds no open security review, the
  // comment is the clean receipt, no review of that commit by the bot says otherwise (one that is not an approval, or has
  // an inline comment), and every thread of its is resolved. Where the card's unresolved flag is true, at least one of
  // them must be, and no review of the bot's may hold a finding no thread answers (`unthreaded`), so the bot has nothing
  // left to fix. Merge trust still refuses the card. `threads_open`, with `holds_finding`: the threads alone keep it from
  // that: one of the bot's is open, they could not be read, or, with the unresolved flag true, none of the bot's is resolved.
  // `card_pending`: a clean receipt with no vouching card while the card still runs a review is not yet an answer, so
  // the wait goes on (`answers`) until the card completes or the wait times out.
  const card = kind === 'comment' ? vouchingReview(issueComments, reviewer, commit, comment, since) : null;
  const objected = (sha) => reviews.some((r) => r.user?.login === reviewer && typeof r.commit_id === 'string' && sameCommit(r.commit_id, sha) && (r.state !== 'APPROVED' || inlineOf(reviewComments, r).length > 0));
  // A review of the bot's, of any commit, that is no approval and has no inline comment: a finding it holds lives in its
  // body, which no thread answers, so resolved threads cannot read over a card that still says a finding is unresolved.
  // A dismissed one of an earlier commit is out of this check alone, since a push never clears it from the history: its
  // open inline threads still hold (`threadsResolved`), and a dismissed one of the head is still an objection (`objected`).
  const unthreaded = reviews.some((r) => r.user?.login === reviewer && !['APPROVED', 'DISMISSED'].includes(r.state) && inlineOf(reviewComments, r).length === 0);
  const answered = card !== null && recordsFinding(card) && securityDone(cardState(newestCard(issueComments, reviewer).body).security_review)
    && isCleanReceipt(comment.body) && !objected(card.commit_sha) && !(card.has_unresolved_findings === true && unthreaded);
  const settled = answered && threadsResolved(threads, reviewComments, reviewer, card.has_unresolved_findings === true);
  const holds = card !== null && holdsFinding(card) && !settled;
  const receipt = kind === 'comment' && card === null && isCleanReceipt(comment.body);
  const pending = receipt && cardRunning(issueComments, reviewer, commit, since);
  const clean = kind === 'comment' && !holds && !pending && (card !== null || receipt);
  return {
    kind, at: comment.created_at, review_id: null, commit_id: card?.commit_sha ?? commit, state: null, line_comments: 0, comment_id: comment.id ?? null,
    ...(clean ? { clean: true } : {}), ...(settled ? { settled_finding: true } : {}),
    ...(holds ? { holds_finding: true } : {}), ...(answered && !settled ? { threads_open: true } : {}), ...(pending ? { card_pending: true } : {}),
  };
};

// The bot's acknowledgement at or after `since`, as { at, headSha } or null: started, not finished. `headSha` is the
// head the acknowledged trigger recorded, or null for a pull request 👀, the status card, or a hand-typed trigger.
// The bot reacts 👀 on the trigger comment, whose payload carries its own `reactions.eyes` count. A trigger that names a
// head outranks a newer status card. The card counts only against a real trigger: it belongs to no single run.
export const acknowledgement = ({ reactions, issueComments = [], reviewer, since }) => {
  const triggered = Number.isFinite(ms(since));
  const atOrAfter = (iso) => Number.isFinite(ms(iso)) && (!since || ms(iso) >= ms(since));
  const prLevel = reactions
    .filter((r) => r.user?.login === reviewer && r.content === 'eyes' && atOrAfter(r.created_at))
    .map((r) => r.created_at)
    .sort((a, b) => ms(b) - ms(a))[0] ?? null;
  if (prLevel) return { at: prLevel, headSha: null };
  const candidates = issueComments
    .filter(
      (c) =>
        atOrAfter(c.created_at) &&
        ((isTrigger(c.body) && (c.reactions?.eyes ?? 0) > 0) ||
          (triggered && c.user?.login === reviewer && isReviewSummaryCard(c.body))),
    )
    .sort((a, b) => ms(b.created_at) - ms(a.created_at));
  const comment = candidates.find((c) => triggerHeadSha(c.body)) ?? candidates[0] ?? null;
  return comment ? { at: comment.created_at, headSha: triggerHeadSha(comment.body) } : null;
};

// The acknowledgement's instant alone: the reported `acknowledged_at`.
export const acknowledgedAt = (input) => acknowledgement(input)?.at ?? null;

// Whether an instant that names no commit still covers the head: false only when the head's committer date is known
// and later. The committer date is a loose proxy for what the bot saw: a commit made before the bot answered but pushed
// after it reads as covered. It decides only when no SHA does.
const coversHead = (at, headCommittedAt) => !(Number.isFinite(ms(headCommittedAt)) && ms(at) < ms(headCommittedAt));

// Two spellings of one commit: equal, or one a prefix of the other, at least 7 hex long (the bot writes 10).
const sameCommit = (a, b) => a === b || (Math.min(a.length, b.length) >= 7 && (a.startsWith(b) || b.startsWith(a)));

// Whether `at`, bound to `sha` when one is known, covers the head: the SHA decides, else the committer-date proxy.
const coversHeadCommit = (sha, at, headSha, headCommittedAt) => (sha && headSha ? sameCommit(sha, headSha) : coversHead(at, headCommittedAt));

// A signal is stale when it no longer covers the head: a review of another commit, or a comment or quota notice for
// another commit. Those two are bound to the commit a comment's "Reviewed commit" line names, else to
// `triggerHead`, the head the trigger they answer recorded; only with neither does the committer date decide.
// A stale quota notice re-requests on purpose, so a later push recovers after a top-up.
export const isStale = (signal, headSha, headCommittedAt = null, triggerHead = null) => {
  if (!signal) return false;
  if (signal.kind === 'review') return Boolean(signal.commit_id) && signal.commit_id !== headSha;
  if (signal.kind === 'comment' || signal.kind === 'quota_exhausted') {
    return !coversHeadCommit(signal.commit_id ?? triggerHead, signal.at, headSha, headCommittedAt);
  }
  return false;
};

// Whether an acknowledgement answers the current head: the SHA its trigger recorded, else `triggerHead` (a 👀 on the
// pull request or the status card names none, and answers the latest trigger), else the committer-date proxy.
export const acknowledgedForHead = (ack, headSha, headCommittedAt, triggerHead = null) =>
  Boolean(ack) && coversHeadCommit(ack.headSha ?? triggerHead, ack.at, headSha, headCommittedAt);

// The fields of the current branch's pull request that name it.
const CURRENT_FIELDS = 'number,headRepository,headRepositoryOwner,url';
// The forge the wait reads and posts through: in the shell's folder, and every REST call names the forge's JSON media type.
const awaitForge = () => forgeFor(undefined, { strictJson: true });

// Reads the signals first and the head last: a push that lands mid-snapshot then makes the gathered signals stale.
const snapshot = (forge, repo, n) => {
  const reviews = forge.reviews(repo, n);
  const reviewComments = forge.reviewComments(repo, n);
  const issueComments = forge.conversationComments(repo, n);
  const reactions = forge.reactions(repo, n);
  const pr = forge.pull(repo, n);
  const headSha = pr.head?.sha ?? null;
  const headCommit = headSha ? forge.commit(repo, headSha) : null;
  return { pr, reviews, reviewComments, issueComments, reactions, headCommittedAt: headCommit?.commit?.committer?.date ?? null };
};

// The local view of the push, through git in the current folder. `pushedHead(repo, branch)` is the upstream commit of
// the checked-out branch when that upstream is `branch` on a remote that fetches from and pushes only to github.com's
// repository `repo` (remoteNamesOnly), else null.
// `behind(a, b)` is whether commit a is a known, strict ancestor of commit b; a commit git does not have is never behind.
export const localGit = (cwd = process.cwd()) => {
  const line = (args) => {
    const r = runGit(args, cwd);
    return r.status === 0 ? r.stdout.trim() || null : null;
  };
  return {
    pushedHead: (repo, branch) => {
      const local = line(['symbolic-ref', '--quiet', '--short', 'HEAD']);
      const remote = local && line(['config', `branch.${local}.remote`]);
      if (!repo || !branch || !remoteNamesOnly(line, remote, `github.com/${repo}`)) return null;
      if (line(['config', `branch.${local}.merge`]) !== `refs/heads/${branch}`) return null;
      return line(['rev-parse', '--verify', '--quiet', '@{u}']);
    },
    behind: (a, b) => a !== b && runGit(['merge-base', '--is-ancestor', a, b], cwd).status === 0,
  };
};

// The whole wait. `forge` (lib/forges), `git` (localGit), `sleep`, and `now` are the only side-effect seams. `gate(repo, n)`, with
// --request, returns { reason } to post nothing, or { marker } to carry in the request (lib/review-gate.mjs).
export const awaitReview = async (opts, { forge = awaitForge(), git = localGit(), sleep = (s) => new Promise((r) => setTimeout(r, s * 1000)), now = () => Date.now(), gate = null } = {}) => {
  if (opts.reviewer === null) {
    return { status: 'no_reviewer', pr: opts.pr === null ? null : Number(opts.pr), repo: opts.repo, reviewer: null, requested: false, signal: null, waited_sec: 0 };
  }
  const repo = opts.repo ?? forge.repo();
  const n = opts.pr ?? String(forge.change(null, CURRENT_FIELDS).number);
  const review = opts.request && gate ? gate(repo, n) : {};
  if (review.reason) return { status: 'review_required', pr: Number(n), repo, reviewer: opts.reviewer, requested: false, reason: review.reason, signal: null, waited_sec: 0 };
  const started = now();
  let s = snapshot(forge, repo, n);
  let head = s.pr.head?.sha ?? null;
  // The head the push left behind, when known. GitHub lags only when it reports a commit the push built on; a head git
  // does not know, or one past the push, is someone else's newer work and counts as the pull request's state.
  const pushed = opts.head ?? git.pushedHead(s.pr.head?.repo?.full_name ?? null, s.pr.head?.ref ?? null);
  const lagging = () => Boolean(pushed && head) && !sameCommit(pushed, head) && git.behind(head, pushed);
  // `notBefore`, when the review record last started over (review/state.mjs startOver): a trigger or an answer before it
  // answers the review it ended, so the wait asks again.
  let since = latest(latestTrigger(s), opts.notBefore ?? null);
  let sinceHead = latestTriggerHead(s);
  let signal = null;
  let requested = false;
  let requestedForHead = null;
  let stale = false;
  let maxRounds = opts.maxRounds ?? DEFAULTS.maxRounds;
  // Whose request comment may carry a recorded cap, read once a wait (recordedMaxRounds).
  const ownRequest = ownComment(forge);
  // One step for the first look and every poll: read the current head, find the newest bot signal, and request once
  // per head when the signal is missing or covers an older head. Returns covered, blocked_quota, round_limit, or null.
  const evaluate = () => {
    head = s.pr.head?.sha ?? null;
    if (lagging()) return null;
    signal = latestBotSignal({ ...s, reviewer: opts.reviewer, since, threads: () => forge.findingThreads(repo, n) });
    stale = isStale(signal, head, s.headCommittedAt, sinceHead);
    const ack = acknowledgement({ reactions: s.reactions, issueComments: s.issueComments, reviewer: opts.reviewer, since });
    // 👀 on a trigger for this head: the bot is mid-review, and a second request only costs another run.
    if (opts.request && !signal && acknowledgedForHead(ack, head, s.headCommittedAt, sinceHead)) return null;
    if (opts.request && (!signal || stale) && requestedForHead !== head) {
      // Accepted residual: a push while a request is in flight at limit - 1 posts one more, so a pull request can end
      // at limit + 1 reviews; the bot exposes no per-trigger completion to reserve against.
      if (opts.keepRecordedCap) maxRounds = Math.max(maxRounds, recordedMaxRounds(s.issueComments, ownRequest) ?? 0);
      if (codexRounds(s.reviews, opts.reviewer) >= maxRounds) return 'round_limit';
      // A request past `grantFloor` uses an extra round, granted on the signals of `validHead`: for any other head, post
      // nothing and hand back `head_moved`, so the caller reads the signals on this head first (lib/review/extension.mjs).
      if (opts.validHead && Number.isInteger(opts.grantFloor) && codexRounds(s.reviews, opts.reviewer) >= opts.grantFloor && !sameCommit(head ?? '', opts.validHead)) return 'head_moved';
      const beforePost = flooredInstant(now());
      const posted = forge.postComment(repo, n, requestCommentBody(head, maxRounds, review.marker ?? null));
      requested = true;
      requestedForHead = head;
      since = postedTriggerInstant(posted) ?? beforePost;
      sinceHead = head;
      signal = null;
      stale = false;
    }
    if (signal?.kind === 'quota_exhausted' && !stale) return 'blocked_quota';
    return answers() ? 'covered' : null;
  };
  // Whether the signal answers the head: fresh, and no receipt whose status card is still running.
  const answers = () => Boolean(signal) && !stale && signal.card_pending !== true;
  const result = (status) => {
    const ack = acknowledgement({ reactions: s.reactions, issueComments: s.issueComments, reviewer: opts.reviewer, since });
    return {
      status,
      pr: Number(n),
      repo,
      reviewer: opts.reviewer,
      head_sha: head,
      pushed_head: pushed,
      // GitHub still reported a head older than the push when the wait ended: re-run once it catches up.
      ...(status === 'timed_out' && lagging() ? { head_lag: true } : {}),
      // A recorded cap counted only from members' requests, because the session's login could not be read.
      ...(opts.keepRecordedCap && ownRequest.viewerFailure() ? { recorded_cap_unread: ownRequest.viewerFailure() } : {}),
      head_committed_at: s.headCommittedAt,
      trigger_at: since,
      requested,
      // The head the last request asked about, which the head seen later may have moved past.
      ...(requested ? { requested_head: requestedForHead } : {}),
      acknowledged_at: ack?.at ?? null,
      // A timeout after the bot acknowledged this head ran past a budget that cannot grow: one re-run without --request
      // is worth its wait. A timeout with nothing acknowledged, or acknowledged for another head, is not.
      ...(status === 'timed_out' ? { retry_recommended: (acknowledgedForHead(ack, head, s.headCommittedAt, sinceHead) && !answers()) || signal?.card_pending === true } : {}),
      // The review round, for `aidrian pr disposition --round`.
      codex_rounds: codexRounds(s.reviews, opts.reviewer),
      ...(status === 'round_limit' ? { max_rounds: maxRounds } : {}),
      signal,
      stale,
      waited_sec: Math.round((now() - started) / 1000),
    };
  };
  const first = evaluate();
  if (first === 'blocked_quota' || first === 'round_limit' || first === 'head_moved') return result(first);
  if (first) return result('already_present');
  // The last sleep is clamped to the remaining budget, so the wait never overruns the shell's cap.
  for (;;) {
    const remainingMs = opts.timeoutSec * 1000 - (now() - started);
    if (remainingMs <= 0) break;
    await sleep(Math.min(opts.intervalSec, Math.ceil(remainingMs / 1000)));
    s = snapshot(forge, repo, n);
    const verdict = evaluate();
    if (verdict === 'blocked_quota' || verdict === 'round_limit' || verdict === 'head_moved') return result(verdict);
    if (verdict) return result('received');
  }
  return result('timed_out');
};

// The review gate for this project: the request passes only with a review on record, and carries its marker.
async function reviewGate(project, config) {
  const { attestation, judgeRequests, originRepo } = await import('./review-gate.mjs');
  const origin = originRepo(project);
  return (repo, n) => {
    const reason = judgeRequests([{ pr: Number(n), repo, markers: [] }], { project, config, origin });
    return reason ? { reason } : { marker: attestation(project, Number(n), repo, origin) };
  };
}

// The `github` and `review` config as the pull request's base branch commits it, so an edit to the working copy's
// config cannot raise the round cap, loosen what happens at it, or hide files from the extra-rounds signals through
// review.ignore, as `aidrian pr review` reads them: { github, review, autonomy, repo, n, baseTip, pr }, with no
// `autonomy` where the base could not be held to. The review record is read
// after this, from the state.dir that base branch commits. GitHub always names the base; a response without one keeps
// the loaded config, with no base tip, and with no hold nothing publishes (publishes).
function committedBase(project, opts, forge, config) {
  const repo = opts.repo ?? forge.repo();
  const n = opts.pr ?? String(forge.change(null, CURRENT_FIELDS).number);
  const pr = forge.pull(repo, n);
  const ref = pr?.base?.ref;
  if (typeof ref !== 'string' || ref === '') return { github: config.github, review: config.review, repo, n, baseTip: null, pr };
  const { committed, baseTip } = holdToBase(project, config, { repo, base: ref });
  return { github: committed.github, review: committed.review, autonomy: committed.autonomy, repo, n, baseTip, pr };
}

// Whether the record goes on the pull request: only after the hold, and unless the base branch's `review.record` is "local".
const publishes = (base) => base.baseTip !== null && base.review.record !== 'local';

// The pull request's review record: the newer of this machine's and its summary comment's (lib/review/state.mjs),
// with `comments`, the pull request's comments as read, for the write back.
async function reviewRecord(project, forge, base) {
  const { heldMessage, readRecord } = await import('./review/state.mjs');
  const { repo, n } = base;
  let comments = [];
  if (publishes(base)) {
    try {
      comments = forge.conversationComments(repo, n) ?? [];
    } catch {}
  }
  const { readReading } = await import('./review/dispatch.mjs');
  const record = readRecord(project, Number(n), comments, repo, () => readReading(forge, repo, n));
  if (record.held !== undefined) throw new Error(heldMessage(Number(n), record.held, record.why, record.finding));
  // `events`: the dispatch-log rows of the extension changes made on it, written once the record is (saveRecord).
  return { state: record.state, comments, events: [] };
}

// Writes the record where the review step does: the state folder and, when it publishes, the pull request's summary
// comment, so another machine continues from the same checks and grants. The extension changes made on it reach the
// dispatch log only once the record is written: a write refused because another command changed the checks meanwhile
// (state.mjs takeRecorded) throws first, and logs none of them.
async function saveRecord(record, { project, config = null, forge, base, status, env = process.env }) {
  const { publishState, writeLocalState } = await import('./review/state.mjs');
  const { postContext } = await import('./review/dispatch.mjs');
  const { extensionLogger } = await import('./review/extension.mjs');
  writeLocalState(project, record.state, { repo: base.repo });
  const log = extensionLogger(project, config, { pr: Number(base.n), repo: base.repo, env });
  for (const row of record.events.splice(0)) log(row);
  if (!publishes(base)) return base.baseTip === null ? 'the forge named no base branch, so nothing was posted' : null;
  // A later save in the same run reads the comments again, so it edits the summary the first one may have posted.
  const again = record.saved === true;
  record.saved = true;
  return publishState(record.state, {
    comments: () => (again ? forge.conversationComments(base.repo, base.n) ?? [] : record.comments),
    post: (body) => forge.postComment(base.repo, base.n, body),
    edit: (id, body) => forge.editComment(base.repo, id, body),
    viewer: () => forge.viewer(),
  }, status, postContext({ forge, repo: base.repo, n: base.n, project, configs: [base, config] }));
}

// The bot's rounds as the history the signals read: its reviews and their inline comments, up to `head`.
function botHistory(extension, { project, forge, base, reviewer, head }) {
  return () => {
    const reviews = forge.reviews(base.repo, base.n) ?? [];
    const comments = forge.reviewComments(base.repo, base.n) ?? [];
    return extension.buildHistory({ root: project.root, rounds: extension.botRounds(reviews, comments, reviewer), baseTip: base.baseTip, head, review: base.review });
  };
}

// The check at the cap for the bot's rounds.
async function botAtCap(result, { project, config, forge, base, record, policy, closing, env }) {
  const extension = await import('./review/extension.mjs');
  const n = Number(base.n);
  const decision = extension.atCap({
    state: record.state, source: 'bot', round: result.codex_rounds, head: result.head_sha, policy, pr: n, repo: base.repo, repoArg: repoFlag(project, base.repo), reviewer: result.reviewer ?? null,
    goal: { title: base.pr?.title ?? null, body: base.pr?.body ?? null },
    command: `aidrian pr await-review ${n} --request${repoFlag(project, base.repo)}`,
    history: botHistory(extension, { project, config, forge, base, reviewer: result.reviewer, head: result.head_sha }),
    // The head of the bot's last review: one read of its reviews, no git. A read that fails says nothing: the cap
    // stands, and no head is named unreviewed.
    lastReviewed: () => {
      try {
        return extension.botRounds(forge.reviews(base.repo, base.n) ?? [], [], result.reviewer).at(-1)?.head ?? null;
      } catch {
        return null;
      }
    },
    log: (row) => record.events.push(row),
    closing,
  });
  const summaryError = await saveRecord(record, { project, config, forge, base, status: decision.status === 'granted' ? 'extension granted' : decision.status, env });
  return { ...result, ...decision, ...(summaryError ? { summary_error: summaryError } : {}) };
}

// A decision still open for the bot (a check, or a grant whose round has not been asked for) when the pull request has
// moved past the head it was made on: read again on the new head before the cap counts it. Returns whether it changed.
async function botRevalidate({ project, config, forge, base, record, reviewer, env, head }) {
  const extension = await import('./review/extension.mjs');
  const open = (record.state.extensions ?? []).filter((entry) => entry.source === 'bot' && extension.sameReviewer(entry, reviewer) && ['judging', 'asking', 'granted'].includes(entry.status));
  if (!head || !open.some((entry) => entry.head !== head)) return false;
  const round = codexRounds(forge.reviews(base.repo, base.n) ?? [], reviewer);
  const entry = open.find((each) => each.round === round);
  if (!entry || entry.head === head) return false;
  extension.revalidate({
    state: record.state, source: 'bot', round, head, reviewer,
    history: botHistory(extension, { project, config, forge, base, reviewer, head }),
    log: (row) => record.events.push(row),
  });
  return true;
}

// Whether a bot answer (latestBotSignal) leaves nothing open: a 👍, a clean comment, or an approving review with no
// inline comment, as the bot history reads it (extension.mjs botRounds). The review stage records a pass by it (stages.mjs recordBot).
export const cleanBotAnswer = (signal) => signal?.kind === 'thumbs_up' || (signal?.kind === 'comment' && signal.clean === true)
  || (signal?.kind === 'review' && signal.state === 'APPROVED' && !(signal.line_comments >= 1));

// Whether the bot's last answer may still hold work: anything but a clean one, no answer at all included.
export const lastBotRoundOpen = (signal) => !cleanBotAnswer(signal);

// The CLI body: prints the result JSON and returns its exit code; a usage or gh error prints one line and returns 1.
// At round_limit after a last bot round that was not clean, `project` gets a lesson; `deps` replaces awaitReview's forge, clock, and sleep, and `env`, in tests.
export async function runAwaitReview(args, config, project = null, deps = {}) {
  try {
    const gate = project && config.github.reviewGate.enabled ? await reviewGate(project, config) : null;
    const opts = parseArgs(args, { reviewer: config.github.reviewer, maxRounds: config.github.maxReviewRounds });
    const forge = deps.forge ?? awaitForge();
    const env = deps.env ?? process.env;
    // The base branch's policy decides only what a request may do: the round cap, and the check at it. A wait that posts
    // nothing reads GitHub alone, so it needs no base branch in this checkout.
    const base = project && opts.reviewer !== null && opts.request ? committedBase(project, opts, forge, config) : null;
    const cap = (base?.github ?? config.github).maxReviewRounds;
    // Each extra round the base branch's github.extraRounds granted the bot raises the cap by one.
    const { closingSwitch, grantedRounds, policyOf, roundCap } = await import('./review/extension.mjs');
    const policy = policyOf(base?.github ?? config.github);
    // Full autonomy's switch for the closing round past the cap, read only once the cap asks it.
    const closing = closingSwitch({ project, committed: base, forge, repo: base?.repo, url: base?.pr?.html_url, base: base?.pr?.base?.ref });
    // A wait on another `--reviewer` than the configured one stays outside the check at the cap: the reruns it prints,
    // and the one `aidrian pr extend` prints, name no `--reviewer`, so they would wait on the configured one.
    const ownReviewer = !args.includes('--reviewer') || opts.reviewer === config.github.reviewer;
    const record = base && opts.request && policy.mode !== 'off' && ownReviewer ? await reviewRecord(project, forge, base) : null;
    // The baseline: an explicit --max-rounds, held to the base branch's cap unless the Human set the override, else that
    // cap. Grants add to it either way, as in `aidrian pr review`.
    const explicit = args.includes('--max-rounds');
    const baseline = explicit ? opts.maxRounds : cap;
    // The routes past the cap the error names, an answer, a typed grant, or the Human's run, exist only for a command the
    // review-rounds rule accepts as a raise, so the rule's own grammar (raiseForm) decides: `aidrian pr await-review <PR>`
    // followed by a raise form, as the agent would write it with the override. Any other, such as a wait that requests
    // nothing or one with `--reviewer`, `--head`, or `--timeout-sec`, gets the cap to report. A wait with no reviewer reads
    // no cap: it ends at once as `no_reviewer`, so a raise of it would request nothing.
    const { raiseForm } = await import('./rules/github/review-rounds.mjs');
    const pr = prNumber(args[0]);
    const step = pr !== null && raiseForm('await-review', args.slice(1)) ? `aidrian pr await-review ${pr} --request` : null;
    const capped = opts.reviewer === null ? null : roundCapProblem(baseline, cap, env, step);
    if (capped) throw new Error(capped);
    // The extra rounds still valid on `head`: a decision made on another head is read again on it first.
    let moved = false;
    const allowFor = async (head) => {
      if (record && (await botRevalidate({ project, config, forge, base, record, reviewer: opts.reviewer, env, head }))) moved = true;
      const granted = grantedRounds(record?.state, 'bot', policy, opts.reviewer, closing);
      // A request past grantFloor uses a grant, and only for the head the grant was read on.
      ({ maxRounds: opts.maxRounds, grantFloor: opts.grantFloor } = roundCap({ baseline, granted }));
      opts.validHead = granted > 0 ? head : null;
      return granted;
    };
    await allowFor(base?.pr?.head?.sha ?? null);
    // A cap an earlier request recorded counts only under the Human's override and with no --max-rounds: a run that gives
    // one uses exactly that count, plus the extra rounds still valid.
    opts.keepRecordedCap = keepsRecordedCap(env, explicit);
    // One deadline for the whole command: a retry after head_moved waits only for what is left of --timeout-sec, so the
    // command still ends inside the shell call it was given.
    const clock = deps.now ?? (() => Date.now());
    const started = clock();
    const budget = opts.timeoutSec;
    const ask = async () => {
      opts.timeoutSec = Math.max(0, budget - (clock() - started) / 1000);
      return awaitReview(opts, { gate, ...deps });
    };
    // The pull request moved between the reads, or during the wait, before a request on a grant: read the grant again
    // on the head the request would be for, then ask again. A few moves in a row end the run without a request.
    const askSettled = async () => {
      let answer = await ask();
      for (let tries = 0; answer.status === 'head_moved'; tries += 1) {
        if (tries === 3) return { ...answer, status: 'timed_out', retry_recommended: true, reason: 'the pull request kept moving before a request on an extra round: run it again' };
        await allowFor(answer.head_sha);
        answer = await ask();
      }
      return answer;
    };
    let result = await askSettled();
    // The check at the cap. The closing round it grants is asked for in this same run, one past the rounds so far.
    while (result.status === 'round_limit' && record) {
      const rounds = result.codex_rounds;
      result = await botAtCap(result, { project, config, forge, base, record, policy, closing, env });
      moved = false;
      if (result.status !== 'granted') break;
      await allowFor(result.head_sha);
      opts.maxRounds = Math.max(opts.maxRounds, rounds + 1);
      result = await askSettled();
    }
    result = { ...result, waited_sec: Math.round((clock() - started) / 1000) };
    // The raise a round_limit prints waits on the configured reviewer: a wait on another `--reviewer` gets none, since
    // its rounds are that reviewer's, and the review-rounds rule approves no `--reviewer`.
    if (moved) await saveRecord(record, { project, config, forge, base, status: result.status, env });
    else if (result.status === 'round_limit' && base && policy.mode === 'off') {
      const { raiseAsk } = await import('./review/extension.mjs');
      result = { ...result, extension: { status: 'off', mode: 'off' }, ...raiseAsk({ pr: Number(base.n), repo: base.repo, source: 'bot', round: result.codex_rounds }) };
    }
    if (result.status === 'round_limit' && !ownReviewer) {
      const { question, options, raise, ...kept } = result;
      result = kept;
    }
    if (result.status === 'review_required') console.error(result.reason);
    // The bot review the Human asked for (`aidrian pr request`): sent once this run posted it, and answered once the
    // bot's answer is in, an answer that was already there included.
    if (project && Number.isInteger(result.pr)) {
      const { answerOwed, markRequestsSent } = await import('./review/pending.mjs');
      // Only this repository's pull request: the same number in another repository is another pull request.
      if (result.requested) markRequestsSent(project, result.pr, result.head_sha ?? null, result.repo);
      if (ANSWERED.has(result.status) && result.head_sha) answerOwed(project, result.pr, 'request', { head: result.head_sha, by: result.reviewer ?? 'bot', repo: result.repo });
    }
    if (result.status === 'round_limit' && project && lastBotRoundOpen(result.signal)) {
      const { recordSignal, roundLimitSignal } = await import('./lesson-signals.mjs');
      const where = sessionIdentity();
      const signal = roundLimitSignal({ repo: result.repo, pr: result.pr, maxRounds: result.max_rounds, rounds: result.codex_rounds, ...where });
      recordSignal(project, signal, { config });
    }
    console.log(JSON.stringify(result, null, 2));
    return exitCodeFor(result.status);
  } catch (err) {
    console.error(`aidrian pr await-review: ${err.message}`);
    return 1;
  }
}
