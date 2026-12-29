// The `review` section of `aidrian session snapshot` (docs/handoff.md#review-stage): this machine's review record for
// the session's newest own open supported pull request, read through the review engine's own read-only reader. Display
// data only, and read-only: the record is read, never written, and no command reads or decides differently because of it.
// Under the default `review.record: "comment"` the authoritative copy lives in a summary comment on the pull request
// that the snapshot does not read, so what this reports is always *this machine's* record, under either setting.
//
// It is its own module, beside lib/session-snapshot-state.mjs, because it is the one section that reads a record: that
// module stays the three sections, lessons, audits, and progress, that read the state folder with no record reader
// behind them, and the record reader's own import is named in one place.
//
// This module starts no process of its own: no git call (foreignRecords gives the reader a project with no checkout
// behind it, so recordFolders answers with one folder and recordsOrigin from the value itself), no forge call, and no
// listing of the records folder. The section's one process is the tie's other half, origin in the checkout the plan
// resolved through, which lib/session-snapshot.mjs hands over as a **reader** (sharedOrigin repoIn) that this module
// calls at the one point the tie needs it (tiedTo), and never otherwise: a session with no pull request, one whose
// record is absent, or one whose branch cannot be the plan's pays nothing for it (docs/handoff.md#run-time).
// The record read itself, below, is the same reads it always was.
// The file name comes from the `prs` row the snapshot already read, through the same `repoKey` every
// writer of that name uses, so nothing here calls recordProblem, recordNames, readdirSync, or opendirSync: that folder
// holds every pull request this machine ever reviewed, plus lock and backup entries, and a per-render listing of it is
// the cost this section exists to avoid. What holds that of the **reader** as well is reviewSection's guard on a row
// whose own repository no reader may compare: the reader answers such a name by listing the folder, so the section
// refuses the row instead of asking (docs/handoff.md#review-stage).

import { lstatSync } from 'node:fs';

import { foreignFile, processUid } from './fs.mjs';
import { recordsFolder } from './project.mjs';
import { repoName } from './remotes.mjs';
import { FINISHED, foreignRecords, openCount, owed, readLocalState, recordFile, sameCommit } from './review/state.mjs';
import { headBranchOf, headRepoOf } from './session-prs.mjs';
import { ownPath, ownState } from './session-snapshot-state.mjs';

// Throws when the entry at `file` belongs to another user than `uid`; returns for one this user owns and for a name
// nothing is there under, which is a record this machine does not keep. It reads the entry with lstat alone: the entry
// at that name is what is judged, never a link's target, and no byte of it is read, since the record read below is the
// one read of the file this section makes.
// Where the system has no user ids, as on Windows, nothing is refused (foreignFile).
function ownRecordFile(file, uid) {
  let stat;
  try {
    stat = lstatSync(file);
  } catch {
    // Nothing there, or no folder above it: this machine keeps no record under that name, which the read below answers.
    return;
  }
  if (foreignFile(stat, uid)) throw new Error(`the review record file ${file} is owned by another user (uid ${stat.uid})`);
}

// The review step's statuses that stop the loop on a head without a verdict: the round limit stands, a reviewer is out
// of quota, or the step did not finish (lib/review/run.mjs). FINISHED is the engine's own set for the other two, the
// statuses after which nothing is left to review on that head, so the ladder reads it rather than keeping a copy.
const STOPPED = new Set(['round_limit', 'blocked_quota', 'incomplete']);

// The pull request whose record the section reports: the newest own open supported row of `rows`. `inherited !== true`
// is the whole of "own" — an earlier session's pull request is that session's review — and it is what the rows actually
// carry: `rank` is set on a *ref* (lib/session-prs.mjs) and reaches no row, whole or shown. `state === 'open'` because a
// review is owed only on an open pull request, and an `unsupported` row names a forge the review engine does not serve
// and, on a branch row, no number to name a file by. The rows come newest first (shownChanges), so the first that holds
// is the newest, and exactly one record is read however many pull requests the session's ledger names.
const reviewedChange = (rows) => rows.find((row) => row.inherited !== true && row.state === 'open' && row.unsupported !== true) ?? null;

// Whether the recorded outcome is for a commit that is no longer the pull request's **current** head: true when both
// are commits and they differ, false when they are the same commit (sameCommit, which allows a short prefix of 7 or
// more), and null when either is missing — no outcome recorded yet, a row a cache an older plugin wrote with no `head`,
// an `unsupported` row, which nulls every key the forge would answer, and a row the forge refused to refresh, whose
// head is the last answer's and no current head, so the caller passes none for it.
// **Null is unknown, never false.** A head that was not read says nothing about whether the review is stale, in either
// direction, and reviewStage reads only `=== true`, so no surface ever reports a moved head from a head it did not read.
const headMovedOf = (recorded, head) => (typeof recorded === 'string' && typeof head === 'string' ? !sameCommit(recorded, head) : null);

// Whether this pull request and the session's resolved plan are **the same task**: the pull request's head branch is
// the branch of the checkout that plan resolved to (`plan.branch`, lib/session-snapshot-state.mjs), **in the repository
// that checkout fetches from** (`plan.origin`, origin's `{ host, path }` as the snapshot read it), each of the three a
// value the snapshot read. The plan's slices and the review's rounds come from two independent sections — the plan of
// a checkout, the newest open pull request of the session's ledger — and a session working on plan A can touch pull
// request B, so without a tie the row would show B's `reviewed` or finding count as A's own progress, which is the one
// thing no surface may do. The branch is the tie because it is what both sides are keyed by: a plan is resolved to a
// checkout and refused by the branch that checkout is on (namesCheckout), and the pull request names the branch its
// head sits on, so where those are one branch in one repository the review is a review of this plan's work.
// **A branch name alone is no tie.** A session on `feat/x` can touch a pull request of another repository, or one whose
// head is a fork's `feat/x`, and its `headBranch` would match this plan's branch though the two share nothing; so the
// row's source repository (headRepoOf) must be origin's own, which is the half of the tie that says *whose* `feat/x`.
// False, never null, where any side is missing — no plan resolved, a plan resolved through a detached checkout or a
// checkout git named by folder alone, an `unsupported` row, a cache an older plugin wrote with no `headBranch` or no
// `headRepo`, a row whose branch or repository no reader may compare (each reader answers null for text of any other
// shape), and a source repository the snapshot could not establish, as where the checkout has no origin or origin's own
// read failed — because a tie that cannot be established is no tie: the compact row keeps the fraction and the review
// shows in the detail panel alone, named by its own repository and number.
// The branch is compared case for case as git spells it: refs differing in case are distinct refs, and a branch is
// compared with a branch git itself reported for the checkout, so folding here would tie a plan to another branch's
// pull request. The repository's path is compared ignoring letter case, as GitHub's paths ignore it and as every other
// reader of this pair does (lib/session-links.mjs ofRepo), and its host as each side spells it.
// **The repository is read last, and only here.** `origin` is a reader, not a value: it answers `{ host, path }` or
// null, and reading it may cost one `git remote get-url origin` in the plan's own checkout (lib/session-snapshot.mjs
// sharedOrigin). Every free half of the tie is settled first — a plan branch, a comparable head branch and source
// repository, and the two branch names being one name — so a snapshot that can never tie, which is every snapshot with
// no record and every one whose pull request is on another branch, asks nothing of git, and a lookup that could time
// out and stop this run's later git calls is never spent on an answer no tie would use.
const tiedTo = ({ branch = null, origin = () => null } = {}, row) => {
  const headBranch = headBranchOf(row);
  const source = headRepoOf(row);
  if (typeof branch !== 'string' || headBranch === null || source === null || branch !== headBranch) return false;
  const repo = origin() ?? null;
  if (repo === null) return false;
  return repo.host === row.host && String(repo.path).toLowerCase() === source.toLowerCase();
};

// The one word for how the review stands, the first row of the ladder that holds (docs/handoff.md#review-stage),
// derived in the plugin so all three surfaces agree, exactly as phaseOf derives `progress.phase`. `head_moved` leads
// because it is a guard on the rest, not an extra: where the head has moved, the open count and the outcome word both
// describe a commit the branch no longer carries. Null where none holds, which is a record with a round and nothing
// else to say about it.
//
// **Every word but `owed` asserts something about the pull request's current head, so each needs the head it rests on
// to have been read — `head_moved` included, since it leads the ladder.** `fresh` says the `prs` row itself is this
// snapshot's own answer and not a cache the forge refused to refresh (`row.stale`): a failed refresh keeps the previous
// head across refresh window after refresh window, so without it `3 open` and `reviewed` would go on being reported for
// a commit a push replaced long ago, and `head moved` would be reported for a commit that may be the current head —
// where a push and a review moved the record on to B while the row still holds the cached A, the comparison is of B
// against A, and that label outranks a valid `owed`. So the row's own head is no current head unless it is `fresh`, and
// the section passes none where it is not, which makes `headMoved` the unknown it is (reviewSection).
// `open` needs `fresh` alone, since openCount already matched the round against the row's head; `stopped` and
// `reviewed` need `headMoved === false` with it, because the outcome word describes the commit the outcome names, and a
// null there — a record with no outcome head, a row from a cache an older plugin wrote with no `head`, or a row whose
// head was not re-read — is an unknown that may never read as a match. `owed` rests on no head at all: a requested
// review is unanswered whatever the branch carries. Where a word is withheld the row falls to `round N` alone, the
// ladder's own null, so a surface reports a count it could not verify nowhere and a number it did not read nowhere.
export function reviewStage({ headMoved, open, owed: owedCount, outcome, fresh }) {
  const current = fresh === true && headMoved === false;
  if (fresh === true && headMoved === true) return 'head_moved';
  if (fresh === true && open > 0) return 'open';
  if (owedCount > 0) return 'owed';
  if (current && STOPPED.has(outcome)) return 'stopped';
  if (current && FINISHED.has(outcome)) return 'reviewed';
  return null;
}

// { pr, repo, tied, stage, round, maxRounds, open, owed, outcome, headMoved, fresh }: this machine's review record for
// the newest own open supported pull request of `rows`, the whole rows the `prs` section read, or null.
// `plan` is what the tie is established from (tiedTo): `branch`, the branch of the checkout the `progress` section
// resolved its plan to, null where it resolved none or that checkout is on no branch, and `origin`, a reader of the
// repository that checkout fetches from, which answers null where there is none or the read failed and is asked only
// where the rest of the tie holds. Together they decide `tied` alone: the whole section is display data, so they never
// change which record is read, only whether a surface may present it as this plan's own measure. With neither given,
// nothing is tied.
// Null, with nothing named in `errors`, when no such row is there and when this machine keeps no record for it: most
// sessions have no pull request, and a pull request with no record here is an answer, not a failed read.
// It throws, so the section is null with `review` in `errors`, when the record file is there and cannot be read at all
// — it belongs to another user (ownRecordFile), or `strict: true` makes the reader throw on a file it cannot open as a
// plain file, one with more than one hard link, one past RECORD_FILE_CAP, and one that is not JSON — and when the state
// folder is inside a checkout or is not the user's own (ownState and ownPath). Without `strict` an unreadable record
// would read as an absent one, and the section would report "no review" for a read that failed.
// `uid` is the user id a record file's owner is compared against, this process's own by default; a test injects another,
// since no test can own a file as another user.
// A file that parses and carries no record of that pull request (wellFormed) is no record, not a failed read: that is
// the review engine's own verdict on the file, which every reader of a record takes, and this one does not overrule it.
// `snapshot: false` skips the adoption baseline localSnapshot prepares for a future write: this reader never writes.
export function reviewSection(ctx, rows, plan = {}, { uid = processUid() } = {}) {
  const row = reviewedChange(rows);
  if (row === null) return null;
  // The records folder is resolved again and must lie inside no checkout, as every folder this snapshot reads below
  // the state folder is; the reader builds the one file name under the state folder it is given.
  ownPath(ctx, recordsFolder(ownState(ctx)));
  // **A row whose own repository no reader may compare has no record here.** `row.repo` is bounded text and nothing
  // more (isChangeRow), so a cached row can carry `notes`, which repoName reads as no repository at all. The reader
  // answers such a name with the newest record of that *number* from **any** repository, by listing this folder
  // (lib/review/state.mjs localState, recordsOf): the row's `headRepo` is what the tie reads (tiedTo), so a row with a
  // comparable head branch and source repository would tie, and another repository's stage and round would be drawn
  // under this plan's phase word — the one reading no surface may give (docs/handoff.md#the-tie) — from the per-render
  // listing this section exists to avoid. Unknown is **no record**, the direction the tie already takes on the origin
  // side, and it is what keeps the header's claim above true of this module's reachable calls, not only of its text.
  if (repoName(row.repo) === null) return null;
  // The reader is given **no** origin repository (foreignRecords' null), so the record of this row's repository is the
  // one keyed `pr-<N>-review-<owner>--<name>.json`, plus an old-name record that names that repository itself. An
  // old-name record that names *no* repository is read for nobody here: it belongs to whichever repository that folder's
  // origin was, which nothing here establishes — the one origin the section costs is read in the checkout the plan
  // resolved through, which is that folder's origin for no reader — and passing the row's own repository in origin's place
  // would make legacyFor's ownership check pass for whichever repository the row happened to name — in a checkout with
  // a fork and an upstream, an old origin record for #7 shown as upstream #7.
  const records = foreignRecords(ownState(ctx), null);
  // **Each file the reader may open must be this user's own** (ownRecordFile). The reader checks a record file's type,
  // link count, and size and never its owner, so without this a `reviews` folder another local account may write could
  // hand the section a planted record, which the compact row, the band, and the cockpit would then present as this
  // machine's own review state. The guard is here rather than in that reader because every reader of a record goes
  // through it, the merge guard among them, and each decides for itself whose records it serves; this one serves this
  // user's alone.
  // The two names come from the reader's own namer, so what is judged is what it opens, and a file it refuses is a
  // **failed read**, `review` in `errors`, never an absent record (docs/handoff.md#review-stage).
  for (const each of [recordFile(records, row.number, row.repo), recordFile(records, row.number)]) ownRecordFile(each, uid);
  const state = readLocalState(records, row.number, row.repo, { strict: true, snapshot: false });
  if (state === null) return null;
  // `fresh` is the whole of whether this row's `head` is the pull request's **current** head: a row the forge refused to
  // refresh carries the head of the last answer, which a push may have replaced. So `headMoved` is the comparison of the
  // recorded outcome's commit with the current head where there is one, and **null, the unknown, where there is none**:
  // comparing the record against a cached commit reports `head moved` for a head that may be current, a word that leads
  // the ladder and outranks a valid `owed`. `open` is openCount's own count, which that function matched against the
  // row's head itself; it stays, since the count was read, and `fresh` is what withholds the word that calls it current.
  const fresh = row.stale !== true;
  const facts = {
    pr: row.number, repo: row.repo, tied: tiedTo(plan, row),
    round: state.rounds.length, maxRounds: ctx.config.github.maxReviewRounds,
    open: openCount(state, row.head), owed: owed(state).length,
    outcome: typeof state.outcome?.status === 'string' ? state.outcome.status : null,
    headMoved: headMovedOf(state.outcome?.head, fresh ? row.head : null), fresh,
  };
  const { pr, repo, tied, ...rest } = facts;
  return { pr, repo, tied, stage: reviewStage(facts), ...rest };
}
