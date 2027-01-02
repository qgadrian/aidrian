// What happened in a pull request's review: the rounds, each pass's result per head, flow verdicts, the Human's
// sign-offs, and the overrides used. It is kept in two places that agree: a file in the state folder, and one summary
// comment on the pull request, edited in place, that carries the same record in a marker so another machine can read it.
// With config.json `review.record: "local"` it is kept in the state folder only, and another machine cannot read it.
//
// The record is the reviewers' word, not proof: an agent with a shell can write it. What protects the review is that
// every entry is visible in the pull request, overrides included: on a repository that is not private, by its engine
// keys alone. The comment carries the posted copy of the record (lib/review/publish.mjs postedCopy), never the record
// itself, and its visible lines are rendered from that copy: finding text, reasons, and names a check withholds stay on
// the machine that recorded them. A machine builds only on another's private copy, and fills them from its own record
// (fillWithheld); a copy that is not private gives it the round count and the id counter to restart from, or a hold
// (readRecord).
//
// The comment carries the record brotli-compressed under `aidrian-review-state-br:`; the older plain-base64 marker is
// still read. A write by this release leaves one record; a write by an older one keeps the compressed marker and adds a
// plain one, so a reader takes the newer of every record a body holds. When even the compressed record would push the comment past
// BODY_LIMIT (GitHub refuses a comment over 65,536 characters), the comment holds `aidrian-review-state-held:<revision>`
// instead: the record stays on the machine that wrote it, and another machine with an older record waits for it
// (readRecord) rather than start over.
//
// Anyone can comment on a pull request, so a summary comment counts only when GitHub says its author belongs to the
// repository (isTrustedCommenter, summaryComment): a stranger's comment never supplies a record.

import { randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, mkdirSync, opendirSync, openSync, readSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { brotliCompressSync, brotliDecompressSync } from 'node:zlib';

import { older, pluginVersion } from '../config-version.mjs';
import { isTrustedCommenter } from '../forges/index.mjs';
import { foreignFile, isObject, processUid } from '../fs.mjs';
import { withGitFacts } from '../git.mjs';
import { realFile, withLocks } from '../jsonl.mjs';
import { isDeepStrictEqual } from 'node:util';
import { recordsFolder, remoteStateDirs, stateDir } from '../project.mjs';
import { originRepo, repoName } from '../remotes.mjs';
import { holdsMerge, isClosed, isFindingId, isMint, listOf, normalizeFindings, recordedFindings, recordFindings, RESTART_HOLDS } from './findings.mjs';
import { keepHuman, keepStandIns, keepWork, reconcilePasses, sameReview } from './record-merge.mjs';
import { escapeLines, fillWithheld, findingsTable, flagName, isPostId, isPrivate, JUDGE_RULING, NO_JUDGE, plainChecker, postedCopy, SESSION_VERDICT, untextedBlocking, WITHHELD } from './publish.mjs';
import { summaryLines as quotaLines } from './quota.mjs';
import { preExistingLines, restartHolds, ruledLines } from './settled.mjs';
import { splitPasses } from './split.mjs';

export const SUMMARY_MARKER = '<!-- aidrian-review-summary -->';
const STATE = /<!--\s*aidrian-review-state:([A-Za-z0-9+/=]+)\s*-->/u;
const STATE_BR = /<!--\s*aidrian-review-state-br:([A-Za-z0-9+/=]+)\s*-->/u;
const HELD = /<!--\s*aidrian-review-state-held:(\d+)\s*-->/u;
// The longest summary comment written with its record; past it the record is held. Under GitHub's 65,536.
export const BODY_LIMIT = 60_000;
export const HELD_LINE = '_Record kept locally; too large for a comment. Another machine waits for the one that wrote it._';
// The held line of a record held because a text check could not run where it was written. It names no word, pattern,
// or list.
export const CHECK_HELD_LINE = '_Record kept locally; a text check could not run on the machine that wrote it. Another machine waits for that one._';
// A decoded record larger than this is not a review record.
const MAX_RECORD = 32 * 1024 * 1024;
// The longest free text, such as a reason, the visible summary shows.
const CLIP = 300;
// The most plan reasons the visible summary lists, as a flow keeps at most 25.
const MAX_REASONS = 25;
// Free text as the visible summary shows it: one line, at most CLIP characters, and no HTML comment opened or closed,
// so a reason cannot carry a record marker of its own into the comment.
export const clip = (text) => String(text).replace(/\s+/gu, ' ').replaceAll('<!--', '&lt;!--').replaceAll('-->', '--&gt;').slice(0, CLIP);

// The note a visual capture's reason ends with when images were ingested for its head (lib/review/visual.mjs).
export const INGEST_NOTE = 'ingested, not captured: ';
// What the summary and the captures comment say in place of a capture's failure once a visual pass has its result.
export const REVIEWED_WITHOUT = 'the visual passes reviewed this head without the capture';

// Whether the record's visual capture failed (failed or unavailable) and a visual pass it was taken for has a result on
// its head: the failure's reason, such as a preview still deploying, then asks for nothing, so the summary and the
// captures comment say the passes reviewed the head without it. A record from before `visual.passes` keeps the failure.
export function visualReviewed(state) {
  const visual = isObject(state?.visual) ? state.visual : null;
  if (!visual || !['failed', 'unavailable'].includes(visual.status) || !Array.isArray(visual.passes)) return false;
  const passes = isObject(state.passes) ? state.passes : {};
  return visual.passes.some((id) => isObject(passes[id]) && typeof passes[id].head === 'string' && passes[id].head === visual.head);
}

// The ingest note of a capture's reason, without the tool's own reason before it, or null.
export function ingestNote(reason) {
  if (typeof reason !== 'string') return null;
  const at = reason.startsWith(INGEST_NOTE) ? 0 : reason.indexOf(`; ${INGEST_NOTE}`);
  return at === -1 ? null : reason.slice(at === 0 ? 0 : at + 2);
}

// Two spellings of one commit: equal, or one a prefix of the other, at least 7 hex long.
export const sameCommit = (a, b) => typeof a === 'string' && typeof b === 'string' && (a === b || (Math.min(a.length, b.length) >= 7 && (a.startsWith(b) || b.startsWith(a))));
// A commit SHA as a command takes it: 7 to 40 hex.
export const SHA_REF = /^[0-9a-f]{7,40}$/iu;
export const SHA_FULL = /^[0-9a-f]{40}$/iu;

// `outcome` is the review step's last return, { status, head, at, reason?, reasons?, depth?, carried_from?, carried_base?, settings? }, which the
// merge guard reads (lib/rules/github/merge-review.mjs). `reasons` and `depth`, on a `none_needed` alone, are its plan's, which
// `aidrian pr auto-merge` reads (lib/pr-auto-merge.mjs reviewProblem). `settings`, on every outcome the review step
// writes once it read the base, is { branch, digest, keys }: the base branch whose `review` group the step planned under,
// as this checkout had it (in-force.mjs baseReviewAt), and that group's digest, whole and per key (review/config.mjs
// reviewSettings); a carried review's is the group its carry was checked under. The gate and the merge guard's unattended
// route refuse a `received`, `none_needed`, or `round_limit` whose settings are missing, or differ from the default
// branch's or the base's now (pr-auto-merge.mjs plannedProblem); a step that finds others starts a new record
// (plannedElsewhere, startOver); a write that names none, such as a stop outside the step, keeps the ones on record. A
// posted copy that keeps the receipt keeps them, so a machine that continues from it does not start over; a redacted one
// (publish.mjs withoutEvidence) does not, and that machine reviews the change again. `startedOver` is when the record
// last started over: a bot answer before it counts for nothing (stages.mjs), and a write that read the record on the
// other side of it reconciles nothing across it (startedApart).
// `carried_from` is the head whose `received` review a clean
// merge from the base branch carried to `head` (lib/review/run.mjs), and `carried_base` the base commit it merged in;
// the summary comment shows both under **Carried review** (carriedLines). `remerge` is { head, from }: the merge head
// whose review covers only what the merge itself changed, and the reviewed head it builds on. `pending` holds the
// reviews owed: { kind: 'request' | 'review', head, at, by, sent?, answered?, repo?, id }. A `request` is a bot review the Human asked for (`aidrian pr request`): `sent` once
// `aidrian pr await-review --request` posts it, `answered` once the bot's answer arrives. A `review` is a gate review
// dispatched: `answered` once `aidrian pr attest` records it or a review step finishes. An entry is never removed, only
// marked, so the review step can merge in what was recorded while it ran (mergePending). `waivers`, there once
// `aidrian pr waive` writes one, lists the judge verdicts the merge guard may take in place of the Human's answer:
// { head, kind: 'round_cap', verdict: 'waive' | 'refuse', reason, judge, at } (lib/review/waiver.mjs). A
// record without it has none. `delegations`, there once `aidrian pr delegate` writes one, lists the Human's answers that
// left the ship decision at the round limit to the session, each with the follow-up issue it was filed as:
// { head, kind: 'round_cap', answer: 'delegate', issue: '<owner>/<name>#<n>', url, by, session, at }
// (lib/review/delegation.mjs). A record without it has none. `substitutes`, there once a floor of full autonomy
// (lib/full-autonomy.mjs) records one, lists what stood in for the Human, each bound to one head: { kind, head, flows? }
// and the fields its kind adds: `round-cap-filed` (review/round-cap-filed.mjs), and `residual-filed` and
// `security-filed` (review/residual-filed.mjs). The review step leaves every entry as its writer recorded it. `residualBriefs` and
// `residualVerdicts`, there once the second of them issued its judge's brief and recorded the judge's answer, keep a head
// to one judge of each kind, with a refusal final; a posted copy holds of both only that a brief was issued (publish.mjs withoutEvidence).
export const emptyState = (pr, repo) => ({ version: 1, revision: 0, pr, repo, rounds: [], passes: {}, signoffs: {}, overrides: [], failures: {}, outcome: null, pending: [] });

// The review step's statuses after which nothing is left to review on that head.
export const FINISHED = new Set(['received', 'none_needed']);
// An outcome's `settings`: the branch its review settings were read from, and their digest (review/config.mjs
// reviewSettings), whole and by key.
const HEX64 = /^[0-9a-f]{64}$/u;
export const isSettings = (settings) => isObject(settings) && typeof settings.branch === 'string' && settings.branch !== '' && typeof settings.digest === 'string' && HEX64.test(settings.digest)
  && isObject(settings.keys) && Object.values(settings.keys).every((each) => typeof each === 'string' && HEX64.test(each));
// The review step's statuses on a head where the review is stopped at its round limit and nothing runs: the cap's check
// waits for its judge, or the cap stands. Not `extension_ask`: there the step waits for the Human's answer to the
// extra-round question, which comes first.
export const CAPPED = new Set(['extension_check', 'round_limit']);

// The open findings of the record's last round, when that round is for `head` and left some; else null. The merge
// guard's round-limit question names this count, and `aidrian pr delegate` holds the record to it.
export function openCount(state, head) {
  const last = Array.isArray(state?.rounds) ? state.rounds.at(-1) : null;
  return isObject(last) && sameCommit(last.head, head) && Number.isInteger(last.open) && last.open > 0 ? last.open : null;
}

// Whether `entry` of `state` is for repository `repo` (null: any), compared as `owner/name` in any case.
export const ofRepo = (state, entry, repo) => {
  const own = entry?.repo ?? state?.repo ?? null;
  return !repo || !own || String(own).toLowerCase() === String(repo).toLowerCase();
};

export const pendingOf = (state) => (Array.isArray(state?.pending) ? state.pending.filter(isObject) : []);

// Marks the owed entries of `kind` on `state` answered by `by`'s answer for `head`. An answer counts for an entry made
// for that head, or for an earlier head that `head` descends from: `isAncestor(a, b)`, git's `merge-base
// --is-ancestor`, the test seam. Time plays no part, so a late answer for an older head never answers a newer head's
// entry. When git cannot tell (an unknown commit, no repository), only the entry's own head counts. Returns how many
// it marked.
// With `repo` (`owner/name`), only an entry for that repository counts: its own `repo`, else the record's.
export function answerPending(state, kind, { head, by, repo = null, isAncestor = () => false }) {
  const covers = (entry) => sameCommit(entry.head, head) || (typeof entry.head === 'string' && typeof head === 'string' && isAncestor(entry.head, head));
  const open = pendingOf(state).filter((entry) => entry.kind === kind && !entry.answered && covers(entry) && ofRepo(state, entry, repo));
  for (const entry of open) entry.answered = { at: new Date().toISOString(), head, by };
  return open.length;
}

// Notes the review step's return on `state`: its outcome, and, once finished by a review, every gate review owed on
// that head or an earlier one it descends from answered.
// `repo` is the step's repository: a gate review owed for another one stays owed.
export function noteOutcome(state, { status, head, reason, carried_from, carried_base, plan, cap, settings }, isAncestor = () => false, repo = null) {
  const carried = typeof carried_from === 'string' ? { carried_from, ...(typeof carried_base === 'string' ? { carried_base } : {}) } : {};
  const reasons = status === 'none_needed' && Array.isArray(plan?.reasons) ? { reasons: plan.reasons.slice(0, MAX_REASONS).map(clip), depth: plan.depth } : {};
  // A round_limit, and a check at the cap waiting for its judge, keep what stopped it (review/run.mjs capCause), this
  // machine's alone: the posted copy drops it.
  const cause = CAPPED.has(status) && isObject(cap) ? { cap } : {};
  // The review settings the step planned under (step.mjs prepareStep `settings`, null for none it could read), which
  // `aidrian pr auto-merge` compares with the branches' now (pr-auto-merge.mjs plannedProblem). A write that gives none,
  // as a stop outside the step or an error, changes only the status: the outcome keeps the ones on record.
  if (settings === undefined) settings = state.outcome?.settings;
  const planned = isSettings(settings) ? { settings: { branch: settings.branch, digest: settings.digest, keys: { ...settings.keys } } } : {};
  state.outcome = { status, head, at: new Date().toISOString(), ...(reason ? { reason: clip(reason) } : {}), ...reasons, ...carried, ...cause, ...planned };
  // A carried outcome ran no review, so it answers none: a review owed on the merge head stays owed.
  if (FINISHED.has(status) && typeof carried_from !== 'string') answerPending(state, 'review', { head, by: status, isAncestor, repo });
  return state;
}

// Whether the review step, planning under `now` (step.mjs prepareStep `settings`, null when the base has no config it
// can read), must start a new record over one whose last outcome is `outcome`: the outcome names other settings, or it
// is decided (FINISHED, CAPPED) and names none, as one written before they were recorded or copied from a posted record.
// Nothing judged under settings other than the ones in force is reused, carried, or certified.
export function plannedElsewhere(outcome, now) {
  if (!isObject(outcome) || !now) return false;
  if (!Object.hasOwn(outcome, 'settings')) return FINISHED.has(outcome.status) || CAPPED.has(outcome.status);
  return outcome.settings?.branch !== now.branch || outcome.settings?.digest !== now.digest;
}

// `state`, in place, as a review that started over: an empty record (emptyState), so its next round is another first
// round, which reconciliation never merges with the old review's (record-merge.mjs sameReview, startedApart), and
// `startedOver` now, before which no bot answer counts. It keeps what no review may lose: the revision, so its next write
// is the newer record; the id counter, so no id is minted twice; the owed entries; full autonomy's stand-ins and judges'
// briefs (keepStandIns); and what holds the merge for the Human, in one record (RESTART_HOLDS, settled.mjs restartHolds),
// whatever the new review's passes find.
export function startOver(state) {
  const at = new Date().toISOString();
  const fresh = { ...emptyState(state.pr, state.repo), revision: state.revision ?? 0, pending: pendingOf(state), startedOver: at };
  if (Number.isSafeInteger(state.idCounter)) fresh.idCounter = state.idCounter;
  keepStandIns(fresh, state);
  keepHolds(fresh, state, at);
  for (const key of Object.keys(state)) delete state[key];
  return Object.assign(state, fresh);
}

// Drops from `state`, in place, every piece of evidence not recorded under the review settings of digest `digest` (the
// step's, prepareStep `settings`): each pass result and quota stop whose `settings` is another digest, or none, as one an
// older release, a dispatch from before a start over, or a step on a base it could not read recorded. Only a result a
// step or an attest recorded under the settings the step plans under is reused, carried, or certified; what the dropped
// results held for the Human stays (keepHolds). A record no step wrote an outcome on, as one an attest wrote first, was
// planned under no settings yet: what it holds with none is judged under the step's, as it always was, and takes them.
export function keepPlannedUnder(state, digest) {
  if (!isObject(state.outcome)) {
    for (const entry of [...Object.entries(isObject(state.passes) ? state.passes : {}).filter(([id]) => id !== RESTART_HOLDS).map(([, result]) => result), ...listOf(state.quotaStops)]) {
      if (isObject(entry) && entry.settings === undefined) entry.settings = digest;
    }
  }
  const foreign = (entry) => !isObject(entry) || entry.settings !== digest;
  const passes = isObject(state.passes) ? state.passes : {};
  const dropped = Object.fromEntries(Object.entries(passes).filter(([id, result]) => id !== RESTART_HOLDS && foreign(result)));
  if (Object.keys(dropped).length) {
    keepHolds(state, { passes: { ...dropped, ...(passes[RESTART_HOLDS] ? { [RESTART_HOLDS]: passes[RESTART_HOLDS] } : {}) } }, new Date().toISOString());
    for (const id of Object.keys(dropped)) delete state.passes[id];
  }
  if (Array.isArray(state.quotaStops)) state.quotaStops = state.quotaStops.filter((stop) => !foreign(stop));
  return state;
}

// Puts what holds the merge for the Human on `from` (settled.mjs restartHolds) into `state`'s one record of them.
function keepHolds(state, from, at) {
  const holds = restartHolds(from);
  if (!isObject(state.passes)) state.passes = {};
  if (holds.length) state.passes[RESTART_HOLDS] = { at, files: null, carried: holds };
  else delete state.passes[RESTART_HOLDS];
}

// Which side of a start over a write is on (startOver `startedOver`), against `read`, the record it was read from: 'disk'
// when the file started over since the read, so the write, as a step or an attest that read the old review, would put
// that review back over the new one; 'state' when the write itself started over, so the file's evidence belongs to the
// old review; else null, as for a state no reader returned.
function startedApart(state, disk, read) {
  if (read === undefined || !isObject(disk)) return null;
  const at = (record) => record?.startedOver ?? null;
  if (at(disk) !== at(read)) return 'disk';
  return at(state) !== at(read) ? 'state' : null;
}

// The reviews still owed on `state`: its pending entries not answered, a request sent included.
// An entry another repository's record moved to its own (adoptOwed) is owed there, not here.
export const owed = (state) => pendingOf(state).filter((entry) => !entry.answered && !entry.moved);

// One list from two copies of `pending`, such as the one on disk and one a long step read before: every entry of
// either, and of an entry in both, each mark either holds.
export function mergePending(a, b) {
  const out = new Map();
  for (const entry of [...pendingOf({ pending: a }), ...pendingOf({ pending: b })]) {
    const key = entry.id ?? `${entry.kind}@${entry.at}@${entry.head}@${entry.by}`;
    const seen = out.get(key) ?? {};
    const merged = { ...seen, ...entry };
    for (const mark of ['sent', 'answered', 'moved']) if (seen[mark] ?? entry[mark]) merged[mark] = seen[mark] ?? entry[mark];
    out.set(key, merged);
  }
  return [...out.values()];
}

// The keys of a finding's thread that map one of the engine's posts, each with the kind of post it names.
const POST_KEYS = Object.freeze({ reviewId: 'review', commentId: 'review_comment', fallbackId: 'comment' });

// Keeps in `state`'s finding index what another write of the record, `other`, closed, marked, or mapped to a post, as
// `pending` is merged (mergePending): a step's write never drops what a write it did not read made, so two machines
// stepping at once, or a stale copy, can neither bring a closed id back as open, drop a security mark, nor lose the post
// an id is mapped to, which a later step would read as unposted and post again under a fresh id. For each id both hold
// as one finding (no two different mint marks; with `strict`, the same mint mark on both): the security mark, which only
// widens (findings.mjs tieTwins); a closed state (findings.mjs CLOSED_STATES, final), with its `closed_in`, over one that
// is not, unless `closed` is false; each post key another write mapped, where this one maps none, and the replies of
// earlier closings it set aside (mergeEarlier), each less one `removed` names as `<kind>:<id>` (a comment this step
// deleted or found gone, delete.mjs removedPosts); and, on the same root thread, the engine's resolve of it
// (mergeResolved), which the forge's thread cannot tell from a person's. An id only one copy holds
// is that copy's alone: nothing is added. Returns the ids it changed.
// A copy that is not private is never built on (readRecord): from one, a step merges with `closed: false` and `strict`,
// the marks and the forge's ids of its own findings alone, numbers and flags that hold no finding text.
export function mergeIndex(state, other, removed = new Set(), { closed = true, strict = false } = {}) {
  const ours = isObject(state?.index) ? state.index : null;
  const theirs = isObject(other?.index) ? other.index : {};
  const changed = [];
  for (const [id, entry] of Object.entries(ours ?? {})) {
    const their = theirs[id];
    if (!isObject(entry) || !isObject(their) || their.id !== entry.id) continue;
    if (strict ? !(isMint(entry.mint) && entry.mint === their.mint) : isMint(entry.mint) && isMint(their.mint) && entry.mint !== their.mint) continue;
    let kept = false;
    if (their.security === true && entry.security !== true) {
      entry.security = true;
      kept = true;
    }
    if (closed && isClosed(their) && !isClosed(entry)) {
      entry.state = their.state;
      if (isObject(their.closed_in)) entry.closed_in = { ...their.closed_in };
      kept = true;
    }
    for (const [key, kind] of Object.entries(POST_KEYS)) {
      const value = isObject(their.thread) ? their.thread[key] : undefined;
      if (!isPostId(value) || removed.has(`${kind}:${value}`) || (isObject(entry.thread) && entry.thread[key] !== undefined)) continue;
      entry.thread = { ...(isObject(entry.thread) ? entry.thread : {}), [key]: value };
      kept = true;
    }
    if (mergeEarlier(entry, their, removed)) kept = true;
    if (mergeResolved(entry, their)) kept = true;
    if (kept) changed.push(id);
  }
  return changed;
}

// Adds to `entry`'s thread the replies another write set aside as a closing before the finding opened again (`earlier`,
// replies.mjs noteReopened), less one `removed` names and this write's own current reply: a step that never read that
// reopen would otherwise take the old reply, such as "Accepted as", for its own closing and post no new one. Returns
// whether it added any.
function mergeEarlier(entry, their, removed) {
  const theirs = isObject(their.thread) && Array.isArray(their.thread.earlier) ? their.thread.earlier : [];
  const ours = isObject(entry.thread) && Array.isArray(entry.thread.earlier) ? entry.thread.earlier : [];
  const added = theirs.filter((id) => isPostId(id) && !removed.has(`review_comment:${id}`) && !ours.includes(id) && entry.thread?.replyId !== id);
  if (!added.length) return false;
  entry.thread = { ...(isObject(entry.thread) ? entry.thread : {}), earlier: [...ours, ...new Set(added)] };
  return true;
}

// Adds to `entry`'s thread the engine's resolve another write recorded on the same root thread (`resolved` with
// `resolvedByEngine`, replies.mjs resolve): the forge's thread shows that it is resolved, never who resolved it, so a
// step that reads it there takes it for a person's resolve, and the finding's thread would stay resolved when it opens
// again (replies.mjs reopenDue). A resolve of a closing this write set aside in `earlier`, a reply of the closing before
// it opened again, is not carried: this write already opened that thread, or is about to. Returns whether it added it.
function mergeResolved(entry, their) {
  const thread = isObject(entry.thread) ? entry.thread : null;
  const other = isObject(their.thread) ? their.thread : null;
  if (!thread || !other || !isPostId(thread.commentId) || thread.commentId !== other.commentId) return false;
  if (other.resolved !== true || other.resolvedByEngine !== true || thread.resolvedByEngine === true) return false;
  if (Array.isArray(thread.earlier) && thread.earlier.includes(other.replyId)) return false;
  Object.assign(thread, { resolved: true, resolvedByEngine: true });
  return true;
}


// This machine's review record of a pull request is one file a repository and number, `pr-<N>-review-<owner>--<name>.json`,
// whichever remote is origin: a record never changes file when the remotes change, as when `gh repo fork` renames
// origin to upstream. GitHub owners hold no `--`, so the name is one repository's. `pr-<N>-review.json` is the old name,
// for a record written before the key, and for a record that names no repository.
const folder = (project) => recordsFolder(project.recordsAt ? project.recordsAt.state : stateDir(project));

// The records of repository `repo` kept in the state folder `state`, as a reader takes a project: no checkout behind it,
// so no git read, and that one folder alone (recordFolders). A merge from another project reads that repository's
// records this way (review/from-projects.mjs), never the merging session's own folder.
// `repo` is what a record that names none counts as here (recordsOrigin), so it must be a repository the caller knows
// this folder's origin to be, never one it merely selected. A caller that cannot establish origin — one that may not
// read git at all, as lib/session-snapshot-review.mjs may not — passes **null**, and then no record naming no
// repository is anybody's here: `legacyFor` serves such a record to a reader of origin's own repository, and a `repo`
// chosen by the reader would make that check pass for whichever repository it asked about, so in a checkout with a
// fork and an upstream an old origin record for #7 could be served as upstream #7.
export const foreignRecords = (state, repo) => Object.freeze({ recordsAt: Object.freeze({ state, repo: repoName(repo) }) });

// The repository a record that names none is for: origin's, or a foreign folder's own (foreignRecords).
export const recordsOrigin = (project) => (project.recordsAt ? project.recordsAt.repo : originRepo(project));
const plainFile = (project, pr) => path.join(folder(project), `pr-${pr}-review.json`);
// What a per-pull-request name adds for repository `repo`: `-<owner>--<name>`, or '' for none. Every file this machine
// keeps of one pull request takes it: the review record, the attest record (review-gate.mjs), and the findings folder of
// a dispatch (dispatch.mjs).
export const repoKey = (repo) => {
  const name = repoName(repo ?? null);
  return name === null ? '' : `-${name.replace('/', '--')}`;
};
function file(project, pr, repo = null) {
  const key = repoKey(repo);
  return key === '' ? plainFile(project, pr) : path.join(folder(project), `pr-${pr}-review${key}.json`);
}
// The file that holds this machine's review record of `pr` of `repo` (the old name when it names none).
export const recordFile = file;

function wellFormed(state, pr) {
  return isObject(state) && state.version === 1 && state.pr === pr && Array.isArray(state.rounds) && isObject(state.passes) && isObject(state.signoffs);
}

// The largest record file read: ten times the largest record seen in use (about 200 KB), far under MAX_RECORD, which
// bounds a record decoded from a comment. A larger file reads as no record.
export const RECORD_FILE_CAP = 2 * 1024 * 1024;
// The most record files of one pull request, and their total bytes, a reader that holds a session no Human attends to
// the record takes (recordProblem): past either, the record is refused rather than read.
export const RECORD_FILES_CAP = 8;
export const RECORD_TOTAL_CAP = 8 * 1024 * 1024;

// The text of the record file `target`, read bounded: { text, key }, { parsed, key } from the memo, { size, key } with
// `stat`, { missing: true }, or { problem }. It is opened without following a link and without waiting on a FIFO, and
// read only when it is a regular file with one link and at most RECORD_FILE_CAP bytes, so a planted link, FIFO, hard
// link, or huge file never stalls a reader, such as the merge guard, past its hook's time, nor leads it to a file
// elsewhere. `key` names the file's version, for the memo.
// With `uid`, the file must belong to that user as well. **Every one of these is judged on the descriptor this function
// read from**, through an `fstat` of it, never on a name: a check by name and a read by name are two calls, and an
// entry created or replaced between them would hand the reader a file the check never saw. So a caller that asks for an
// owner gets a record from a file of that user or no record at all, with no window in between.
const NO_FOLLOW = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
function recordText(target, { stat: only = false, uid = ownerUid } = {}) {
  let fd;
  try {
    fd = openSync(target, NO_FOLLOW);
  } catch (error) {
    return error.code === 'ENOENT' || error.code === 'ENOTDIR' ? { missing: true } : { problem: `it cannot be opened as a plain file (${error.code ?? 'no code'})` };
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) return { problem: 'it is not a regular file' };
    if (foreignFile(stat, uid)) {
      refusedOwner ??= target;
      return { problem: `it is owned by another user (uid ${stat.uid})` };
    }
    if (stat.nlink !== 1) return { problem: `it has ${stat.nlink} hard links` };
    if (stat.size > RECORD_FILE_CAP) return { problem: `it is larger than ${RECORD_FILE_CAP} bytes` };
    // The identity half of the key comes from a second `fstat` of **this same descriptor**, asked for `{ bigint: true }`:
    // an inode is a 64-bit identifier and a `Number` holds 53 bits of one exactly, so two files of one device can round
    // to the same key, while the owner, the link count, and the size this read is bounded by are the `Number`s the guard
    // above and the buffer below need. Both stats answer for the one open file, so the key still names what was read.
    const ids = fstatSync(fd, { bigint: true });
    const key = `${ids.dev}:${ids.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
    if (only) return { size: stat.size, key };
    if (memo?.has(target) && memo.get(target).key === key) return { key, parsed: memo.get(target).parsed, text: memo.get(target).text };
    const buffer = Buffer.alloc(stat.size);
    const read = readSync(fd, buffer, 0, stat.size, 0);
    return { text: buffer.subarray(0, read).toString('utf8'), key };
  } catch (error) {
    return { problem: `it cannot be read (${error.code ?? 'no code'})` };
  } finally {
    closeSync(fd);
  }
}

// The records parsed while withRecordMemo runs, by file and version: a reader that reads one record many times, as the
// merge guard does through its several record readers, parses each file once. Null outside it.
let memo = null;
export function withRecordMemo(fn) {
  if (memo) return fn();
  memo = new Map();
  try {
    return fn();
  } finally {
    memo = null;
  }
}

// Runs `fn`; returns [its value, (target) => the raw text of the record file `target` as `fn` first read it, or null].
let texts = null;
// Only known review-request decisions opt in; other readers keep their existing fallback contract.
let strictReads = false;
// The user a record file must belong to while a reader that asked for one runs (readLocalState's `uid`), or null, which
// is **the default every caller keeps**: a state folder written under another user id, as a container run or a
// differently owned checkout leaves, would otherwise start reading as no record for every reader at once. A reader that
// decides from the record asks for its own user; one that reports what it finds does not have to.
let ownerUid = null;
// The first record file a read inside withOwnRecords refused for its owner, or null: what that read would have taken
// and did not.
let refusedOwner = null;

// [what `read()` gave, the first record file it would have taken that belongs to another user]. Every record file read
// inside `read` must belong to `uid`: the user already required, else this process's own. **A record refused is not a
// record absent**, so a caller that decides from the record — the merge guard, the auto-merge gate, the sign-off check —
// takes the second value as its own refusal and waits, rather than deciding from what is left: an account that may
// write a records folder can replace the real record as easily as plant one, and the two look the same to a reader
// that only asks whether a record is there.
export function withOwnRecords(read, { uid = ownerUid ?? processUid() } = {}) {
  const previousUid = ownerUid;
  const previousRefused = refusedOwner;
  if (uid !== null) ownerUid = uid;
  refusedOwner = null;
  try {
    return [read(), refusedOwner];
  } finally {
    const found = refusedOwner;
    ownerUid = previousUid;
    refusedOwner = previousRefused ?? found;
  }
}

// What a caller tells a person when it refuses such a file. The file is named because it is the one thing to act on.
export const foreignRecordWhy = (file) => `the review record file ${file} belongs to another user, so what it holds is no review record of this machine's`;
function withTexts(fn) {
  const previous = texts;
  const seen = texts = new Map();
  try {
    return [fn(), (target) => seen.get(target) ?? null, seen];
  } finally {
    texts = previous;
  }
}

function readFile(target, pr, observed = undefined) {
  const cached = memo?.get(target);
  const snapshot = cached?.text === observed ? cached : { text: observed };
  const read = observed === undefined ? recordText(target) : snapshot;
  if (strictReads && read.problem) throw new Error(read.problem);
  if (texts && !texts.has(target)) texts.set(target, read.text ?? (read.parsed === undefined ? null : JSON.stringify(read.parsed)));
  let parsed = read.parsed;
  if (parsed === undefined) {
    if (read.text === undefined) return null;
    try {
      parsed = JSON.parse(read.text);
    } catch (error) {
      if (strictReads) throw error;
      parsed = null;
    }
    // An observed snapshot has no filesystem version: it must never replace a versioned memo entry.
    if (read.key !== undefined) memo?.set(target, { key: read.key, parsed, text: read.text });
  }
  // Each reader gets its own copy: readers change the record they read.
  const state = parsed === null ? null : structuredClone(parsed);
  return wellFormed(state, pr) ? { failures: {}, overrides: [], outcome: null, pending: [], ...state } : null;
}

// Why this machine's record files of pull request `pr` cannot all be read as records, or null: more than
// RECORD_FILES_CAP of them, or more than RECORD_TOTAL_CAP bytes in all, in every folder of this project's records
// (recordFolders), one that recordText refuses, or a folder past RECORD_LIST_CAP entries, each read one at a time
// (recordNames). Nothing is parsed. A reader that holds a session no Human attends to the record, such as the merge
// guard, refuses the merge on it, before it reads the record: a record it cannot read may be one planted to read as no
// record, or to spend the hook's time. `pastDeadline()` stops the walk.
// **A file of another user is such a record**, so `uid` is this process's own user here, where readLocalState's is
// null: every caller of this function decides from the record rather than reporting it, and a record file another
// local account owns is one it must refuse rather than read. A test injects another user id.
export function recordProblem(project, pr, { pastDeadline = () => false, uid = processUid() } = {}) {
  let count = 0;
  let total = 0;
  for (const dir of recordFolders(project)) {
    const listed = recordNames(dir, pr, { pastDeadline });
    if (listed.problem) return listed.problem;
    for (const name of listed.names) {
      if (pastDeadline()) return `the review record files of #${pr} could not all be checked in time`;
      count += 1;
      if (count > RECORD_FILES_CAP) return `this machine holds more than ${RECORD_FILES_CAP} review record files of #${pr}, more than any review writes`;
      const read = recordText(path.join(dir, name), { stat: true, uid });
      if (read.problem) return `the review record file ${path.join(dir, name)} ${read.problem}`;
      total += read.size ?? 0;
      if (total > RECORD_TOTAL_CAP) return `the review record files of #${pr} hold more than ${RECORD_TOTAL_CAP} bytes, more than any review writes`;
    }
  }
  return null;
}

// The old-name record `old`, for a reader of repository `repo`, or null: one that names `repo`, or one that names none
// when `repo` is origin's.
// `own` false is a record from a folder another remote's URL keys (recordFolders): one there that names no repository is
// nobody's here, since that folder's origin was another repository, and is never served.
export function legacyFor(project, old, repo, { own = true } = {}) {
  if (!old) return null;
  const named = repoName(old.repo ?? null);
  if (named !== null) return named === repoName(repo) ? old : null;
  return own && repoName(repo) === recordsOrigin(project) ? old : null;
}

// The folders of this project's review records: its state folder's, then those of the default state folders its other
// remotes' URLs name (project.mjs remoteStateDirs), where its records sat before a change of remotes moved the folder.
// A failure to list the others leaves its own.
export function recordFolders(project) {
  if (project.recordsAt) return [folder(project)];
  let others = [];
  try {
    others = remoteStateDirs(project).map(recordsFolder);
  } catch {}
  return [folder(project), ...others];
}

// The most entries of a records folder a listing reads: far more than a project's records take (about one entry a pull
// request), so a folder a confined session filled with planted entries never holds a reader, such as the merge guard,
// past its hook's time. The merge guard refuses an unattended merge past it (recordProblem).
export const RECORD_LIST_CAP = 20_000;

// The record files of number `pr` in `dir`, read one entry at a time: { names }, or { problem, names } past
// RECORD_LIST_CAP entries, past `pastDeadline()`, when the folder is there and cannot be opened, or when its listing
// fails partway, with the names read until then. A folder that is not there holds none. `opendir` is a test's.
export function recordNames(dir, pr, { pastDeadline = () => false, opendir = opendirSync } = {}) {
  const names = [];
  let handle;
  try {
    handle = opendir(dir);
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return { names };
    return { names, problem: `the review records folder ${dir} cannot be listed (${error.code ?? 'no code'})` };
  }
  try {
    for (let seen = 0; ; seen += 1) {
      const entry = handle.readSync();
      if (entry === null) return { names };
      if (seen >= RECORD_LIST_CAP) return { names, problem: `the review records folder ${dir} holds more than ${RECORD_LIST_CAP} entries, more than any project's records take` };
      if (seen % 256 === 0 && pastDeadline()) return { names, problem: `the review records folder ${dir} could not be listed in time` };
      const { name } = entry;
      if (name === `pr-${pr}-review.json` || (name.startsWith(`pr-${pr}-review-`) && name.endsWith('.json'))) names.push(name);
    }
  } catch (error) {
    return { names, problem: `the listing of the review records folder ${dir} failed partway (${error.code ?? 'no code'})` };
  } finally {
    try {
      handle.closeSync();
    } catch {
      // Closed already.
    }
  }
}

// Every record file of number `pr` in `dir`: { file, state }. Past RECORD_LIST_CAP entries, only those among the
// entries read: the merge guard refuses an unattended merge on such a folder before it reads any (recordProblem).
function filesIn(dir, pr, sources = undefined) {
  const listed = recordNames(dir, pr);
  if (strictReads && listed.problem) throw new Error(listed.problem);
  return listed.names.map((name) => {
    const file = path.join(dir, name);
    return { file, state: readFile(file, pr, sources?.get(file)) };
  }).filter((each) => each.state);
}

// Every record this machine holds of number `pr`, whatever its repository, in every folder of this project's records
// (recordFolders), the first found of each repository: one in a folder a change of remotes left behind counts, so a
// merge guard never reads it as absent.
// A record naming no repository counts only from this project's own folder (legacyFor).
function recordsOf(project, pr) {
  const seen = new Set();
  const out = [];
  for (const [at, dir] of recordFolders(project).entries()) {
    for (const { state } of filesIn(dir, pr)) {
      const key = repoName(state.repo ?? null) ?? '';
      if (at > 0 && key === '') continue;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(state);
    }
  }
  return out;
}

// The repositories this machine holds a review record of number `pr` for, as `owner/name`, once each; a record naming
// none counts as ''.
export const recordRepos = (project, pr) => [...new Set(recordsOf(project, pr).map((state) => repoName(state.repo ?? null) ?? ''))];

// The entries owed on pull request `pr` of `repo` that another repository's record of that number holds: a record
// written before the key held every repository's owed entries, each naming its own. The entries alone, never the record:
// they are `repo`'s, and the merge guard keeps refusing on them.
// An entry the owed repository's own record already holds, by id, is counted there alone, as when the other record could
// not be marked `moved` (adoptOwed) or a stale write of it dropped the mark.
export function owedElsewhere(project, pr, repo) {
  const target = repoName(repo);
  if (target === null) return [];
  const held = new Set(pendingOf(readLocalState(project, pr, target)).map((entry) => entry.id).filter(Boolean));
  return recordsOf(project, pr)
    .filter((state) => repoName(state.repo ?? null) !== target)
    .flatMap((state) => pendingOf(state).filter((entry) => !entry.moved && repoName(entry.repo ?? null) === target && !(entry.id && held.has(entry.id))));
}

// This machine's review record of pull request `pr` of `repo`, or null: that repository's own, never another's. Its file;
// else a record under the old name that names it, or names none when `repo` is origin's (legacyFor). With no `repo` (a
// reader that cannot tell it, such as a merge with no `-R`, which merge-review.mjs refuses when the number has records
// of several repositories), the newest record of that number.
// A record found nowhere in this project's state folder is looked for in the folders a change of remotes left behind
// (recordFolders), under the same rules; the next write puts it in this project's own folder.
// When the repository's own file and an old-name record for it both sit in one folder, as when a session on an older
// plugin kept writing the old name, the record is their merge (mergeRecords), so neither's Human entries are lost.
// One call reads each folder's roots, prefix, and remote URLs once (lib/git.mjs withGitFacts), or as the open call does.
// Evidence-only readers do not prepare a future write's adoption baseline; normal readers keep exact source snapshots.
// `uid` is the user every record file this call reads must belong to, checked on the descriptor it reads from
// (recordText), and null, no check at all, for every caller that asks for none. A nested read inside one that asked
// never relaxes it. With `strict` a file of another user throws, as every other unreadable file does; without it, such
// a file reads as no record, which is this reader's own fallback contract.
export function readLocalState(project, pr, repo, { strict = false, snapshot = true, uid = null } = {}) {
  const previousStrict = strictReads;
  const previousUid = ownerUid;
  strictReads ||= strict;
  if (uid !== null) ownerUid = uid;
  try {
    return withGitFacts(() => snapshot ? localSnapshot(project, pr, repo).state : localState(project, pr, repo));
  } finally {
    strictReads = previousStrict;
    ownerUid = previousUid;
  }
}

// Snapshots come from the reads that selected the state, including absent sources and memo hits.
// The local baseline and the selected (possibly remote) baseline are distinct, and never serialized.
const readFrom = new WeakMap();
const selectedFrom = new WeakMap();
const sourcesFrom = new WeakMap();
function localSnapshot(project, pr, repo) {
  const [state, , sources] = withTexts(() => localState(project, pr, repo));
  noteRead(project, state, state, sources);
  return { state, sources };
}

function noteRead(project, state, record, sources = new Map()) {
  if (!isObject(state)) return state;
  readFrom.set(state, record ? structuredClone(record) : null);
  // The opening eligibility view includes the same owed-source adoption as the locked writer.
  // Keep the exact local baseline separate: it still detects a concurrent change to that record.
  const opening = { ...state, pending: mergePending(record?.pending, state.pending) };
  const [selected, , adoptedSources] = withTexts(() => adoptedCopy(project, opening, sources));
  for (const [file, text] of adoptedSources) if (!sources.has(file)) sources.set(file, text);
  selectedFrom.set(state, structuredClone(selected));
  sourcesFrom.set(state, sources);
  return state;
}

function localState(project, pr, repo) {
  if (repo === undefined || repo === null || repoName(repo) === null) return recordsOf(project, pr).reduce((a, b) => newer(a, b), null);
  const key = repoKey(repo);
  for (const [at, dir] of recordFolders(project).entries()) {
    const own = readFile(path.join(dir, `pr-${pr}-review${key}.json`), pr);
    const old = legacyFor(project, readFile(path.join(dir, `pr-${pr}-review.json`), pr), repo, { own: at === 0 });
    if (own && repoName(own.repo ?? null) !== null && repoName(own.repo) !== repoName(repo)) return null;
    if (own && old) return mergeRecords(own, old);
    if (own || old) return own ?? old;
  }
  return null;
}

// Two records of one pull request and repository that grew apart on this machine, as one: the newer of them, with every
// Human entry and every pass, round, owed entry, and finding mark of the other when both are copies of one review
// (record-merge.mjs, mergePending, mergeIndex). Neither argument is kept apart: the newer one is the result.
export function mergeRecords(a, b) {
  const base = newer(a, b);
  return absorb(base, base === a ? b : a);
}

// `base` with what `other`, another copy of its record, holds and it lacks (mergeRecords).
function absorb(base, other) {
  keepHuman(base, other);
  keepWork(base, other);
  base.pending = mergePending(base.pending, other.pending);
  // Accepted limit: mergeIndex adds no index entry `base` lacks, so a finding of a pass or round only `other` holds, closed
  // there, may read as open again until its pass re-runs. Only two copies a mixed set of plugin versions let grow apart
  // are merged, which is rare, and an open finding only asks for one more look, never lets a merge through.
  mergeIndex(base, other);
  // The merged read is normalized as a write is (findings.mjs normalizeFindings): a security finding of one copy marks its
  // twins in the other, and a body acceptance that mark ends blocks again, before any reader judges the record. It
  // writes no index entry: a later write does. An attest's, or a step's once a stage of its plan completes, names the
  // range that closes a fixed finding; any other write closes the entry with no range, which only its display reads.
  normalizeFindings(base);
  return base;
}

// Every write raises the record's revision, so the newer of two records is the one written last. Before it, the one
// writer of finding ids keeps the finding index, giving an entry to each id that has none, and every twin of a security
// finding the record holds takes the mark (findings.mjs recordFindings), so the copy it posts carries both.
// With `repo`, the repository of the command that writes, a state that names another is refused, and one that names none
// takes `repo`: a command writes its own repository's record alone.
// A write first takes in what another command recorded in the same file since `state` was read (takeRecorded), so a
// review step that held its copy for minutes never loses an `attest`, a sign-off, or an extension recorded meanwhile.
// `removed` names the posts this write deleted or found gone (delete.mjs removedPosts), which that merge never maps again.
// `decide(taken, moved)`, when given, runs after that merge and before the record is written, with the ids of the passes it
// took and `extensions` when it took the file's extension checks, so the review step sets its outcome from the very read
// the write merged (run.mjs settle), and whether the file's text is not the one readRecord read: a throw writes nothing.
// One call reads each folder's roots, prefix, and remote URLs once (lib/git.mjs withGitFacts), or as the open call does.
export function writeLocalState(project, state, options) {
  try {
    return withGitFacts(() => withReviewLocks(project, state.pr, state.repo ?? options?.repo, () => writeState(project, state, options), options?.companions));
  } catch (error) {
    error.reviewPersistence = true;
    throw error;
  }
}

// Lock every source the merge can read or move, even an absent canonical/legacy file.
// Relisting refuses a new source instead of acquiring a nested lock out of order.
function reviewPaths(project, pr, repo) {
  return recordFolders(project).flatMap((dir) => {
    const listed = recordNames(dir, pr);
    if (listed.problem) throw new Error(listed.problem);
    return [path.join(dir, `pr-${pr}-review${repoKey(repo)}.json`), path.join(dir, `pr-${pr}-review.json`), ...listed.names.map((name) => path.join(dir, name))];
  });
}

let transactionPaths = null;
export function withReviewLocks(project, pr, repo, fn, companions = []) {
  for (const companion of companions) companion.prepare();
  const paths = [...reviewPaths(project, pr, repo), ...companions.map((entry) => entry.file)];
  const held = new Set(paths.map(realFile));
  if (transactionPaths && [...held].some((entry) => !transactionPaths.has(entry))) {
    throw new Error('the review record paths changed inside a transaction; nothing was recorded. Run the command again');
  }
  return withLocks(paths, () => {
    if (reviewPaths(project, pr, repo).some((entry) => !held.has(realFile(entry)))) {
      throw new Error('the review record paths changed while this command ran; nothing was recorded. Run the command again');
    }
    const previous = transactionPaths;
    transactionPaths = held;
    try {
      return fn();
    } finally {
      transactionPaths = previous;
    }
  });
}

// Optimistic authority decisions are valid only on the evidence they judged.
// Call inside decide, after the locked merge; never wrap forge work in this callback.
// A sign-off audit on an unrelated flow and persistence stamps are not eligibility evidence.
const eligibilityEvidence = (state) => {
  if (!state) return state;
  return Object.fromEntries(Object.entries(state).filter(([key]) => !['revision', 'updatedAt', 'pluginVersion', 'signoffs', 'overrides'].includes(key)));
};
export const unchangedReview = (pr, select = eligibilityEvidence, message = null) => (_taken, moved, latest) => {
  if (latest) moved = !isDeepStrictEqual(select(latest.read), select(latest.disk));
  if (latest && select === eligibilityEvidence && !isDeepStrictEqual(owed(latest.selected), owed(latest.state))) moved = true;
  if (moved) throw new Error(message ?? `the review record of #${pr} changed while this command ran; nothing was recorded. Run the command again`);
};

function writeState(project, state, { repo = null, removed = new Set(), decide = undefined, beforeWrite = undefined, preserveRevision = false, settleExtensions = false } = {}) {
  ownedBy(state, repo);
  const target = file(project, state.pr, state.repo);
  const { state: disk, sources } = localSnapshot(project, state.pr, state.repo);
  const read = readOf(state);
  reconcileSources(disk, read, sourcesFrom.get(state), sources);
  const taken = takeRecorded(state, disk, { removed, read, selected: selectedFrom.get(state), decide: settleExtensions ? () => {} : undefined });
  const marks = adoptOwed(project, state);
  normalizeFindings(state);
  const observed = sourcesFrom.get(state);
  const moved = !isDeepStrictEqual(disk, read) || (observed && [...observed].some(([name, text]) => {
    const now = sources.has(name) ? sources.get(name) : recordText(name).text ?? null;
    return now !== text;
  }));
  decide?.(taken, Boolean(moved), { read, disk, selected: selectedFrom.get(state), state });
  recordFindings(state, null, null);
  if (!preserveRevision) {
    state.revision = (state.revision ?? 0) + 1;
    state.updatedAt = new Date().toISOString();
  }
  const plain = plainFile(project, state.pr);
  const old = readFile(plain, state.pr);
  if (target === plain && old && repoName(old.repo ?? null) !== null) {
    throw new Error(`the review record of #${state.pr} under its old name is ${repoName(old.repo)}'s, and a record that names no repository does not replace it`);
  }
  const legacy = target !== plain && legacyFor(project, old, state.repo);
  stampVersion(state, [disk, old]);
  const serialized = `${JSON.stringify(state, null, 2)}\n`;
  const movedRecords = marks.map(({ other, record, ours, target: destination }) => {
    for (const entry of ours) entry.moved = destination;
    return { other, text: `${JSON.stringify(record, null, 2)}\n` };
  });
  beforeWrite?.();
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, serialized);
  for (const { other, text } of movedRecords) writeFileSync(other, text);
  if (legacy) rmSync(plain, { force: true });
  noteRead(project, state, JSON.parse(serialized), new Map([[target, serialized]]));
}

// A lower-revision legacy file can change a pass hidden by mergeRecords' chosen copy.
// Compare each exact source read before reconciling the candidate with the resulting local evidence.
function reconcileSources(disk, read, observed, sources) {
  if (!disk || !read || !observed || !sameReview(disk, read)) return;
  const merged = { passes: structuredClone(disk.passes ?? {}) };
  let changed = false;
  for (const [name, text] of observed) {
    const now = sources.get(name);
    if (text === now || !text || !now) continue;
    let before, after;
    try {
      before = JSON.parse(text);
      after = JSON.parse(now);
    } catch { continue; }
    if ([before, after].some((source) => repoName(source.repo) !== null && repoName(source.repo) !== repoName(read.repo))) continue;
    if (!sameReview(before, read) || !sameReview(after, read)) continue;
    const taken = reconcilePasses(merged, after, before, read);
    changed ||= taken.length > 0;
  }
  if (changed) disk.passes = merged.passes;
}

// The local record `state` was read from (noteRead), null for none, or undefined when no reader returned `state`.
const readOf = (state) => (readFrom.has(state) ? readFrom.get(state) : undefined);

// Whether `disk`, this machine's record file now, holds another write made since `state` was read: { since }, the time
// passes recorded after count from, or null. With `read`, the local record `state` was read from (null for none): the
// file is another write when it is not that record, by revision and write time, whatever revision a posted copy gave
// `state`, and it continues the review read, as `state` does, by the first round (sameReview). A record read with no
// round yet is continued by any first round, so a write during the first round is kept; a `state` that started another
// review than the one read takes nothing. Without `read`, as for a state no reader returned, the file is another write
// when it is newer than `state` and written at another time, of the same review.
function sinceRead(state, disk, read) {
  if (!isObject(disk)) return null;
  if (read !== undefined) {
    if (read && isDeepStrictEqual(disk, read)) return null;
    if (read?.rounds.length && !(sameReview(read, disk) && sameReview(state, read))) return null;
    return { since: read?.updatedAt ?? '' };
  }
  if (newer(state, disk) !== disk || disk.updatedAt === state.updatedAt || !sameReview(state, disk)) return null;
  return { since: state.updatedAt ?? '' };
}

// Takes into `state` what another write of its file, `disk`, recorded since `state` was read (sinceRead; `read` is the
// local record it was read from), by mergeRecords' rule for two copies of one review, with `state` as the base, so this
// write's own changes stand: every Human entry `state` lacks (keepHuman), the owed entries (mergePending), the passes
// changed independently since the read, with divergent same-pass changes refused; each
// finding index entry `state` lacks, such as one an `attest` minted, and each release of a hold (findings.mjs
// endReleased); what `disk` closed, marked, or mapped in the index (mergeIndex); and the higher id counter and revision, so the next write is past both. The extension checks are the
// one exception, when the file's are not the ones `state` was read with (none, for a state no reader returned, such as
// a new record's). A write that passes `decide`, the review step's or a ruling's, keeps the file's whole, a judge's verdict or
// the Human's answer over the step's change, and `extensions` is among the ids taken, so the step saves the retry and
// its next step reads the checks again. Any other write keeps them too when it did not change them itself, as an
// attest; one that did, such as `aidrian pr extend` recording a verdict, throws (extensionsConflict) before it changes
// `state`, so nothing is written and its caller reports nothing as recorded.
// A write with no other writer since its read writes what it holds. No entry of `state` is dropped, and no open
// finding of `disk`. Then `decide(taken)` runs, with the ids of the passes taken and `extensions`, [] when none.
// Returns those ids.
// The persistence caller holds the complete source and companion lock set. Independent passes that mint the same
// finding id still keep `state`'s index entry, as keepWork accepts; locks add no distributed identity authority.
export function takeRecorded(state, disk, { removed = new Set(), read = undefined, decide = undefined, selected = read } = {}) {
  if (read === undefined && sameReview(state, disk)) {
    for (const [id, pass] of Object.entries(state.passes ?? {})) {
      if (disk?.passes?.[id] && !isDeepStrictEqual(pass, disk.passes[id])) {
        throw new Error(`the review record changed pass ${id} without an opening snapshot; nothing was recorded. Run the command again`);
      }
    }
  }
  const taken = mergeSince(state, disk, removed, read, typeof decide === 'function', selected);
  decide?.(taken);
  return taken;
}

// The refusal of a command whose own change to the extension checks meets another write's (takeRecorded).
export const extensionsConflict = (pr) =>
  `the review record of #${pr} changed while this command ran: another write changed its extension checks, so nothing was recorded. Run the command again on the current record`;

function mergeSince(state, disk, removed, read, step, selected) {
  const apart = startedApart(state, disk, read);
  if (apart === 'disk') throw new Error(`the review record of #${state.pr} started over while this command ran, when the base branch changed its review settings, so nothing was recorded: run \`aidrian pr review ${state.pr}\` again`);
  const gate = sinceRead(state, disk, read);
  if (!gate) return [];
  // A write that started the review over takes only what no review may lose from the file: the owed entries, the id
  // counter, and the revision. Its passes, the Human's words, and the rest belong to the review it ended.
  if (apart === 'state') {
    state.pending = mergePending(disk.pending, state.pending);
    if (Number.isSafeInteger(disk.idCounter) && disk.idCounter > (Number.isSafeInteger(state.idCounter) ? state.idCounter : 0)) state.idCounter = disk.idCounter;
    state.revision = Math.max(state.revision ?? 0, disk.revision ?? 0);
    return [];
  }
  const json = (list) => JSON.stringify(Array.isArray(list) ? list : []);
  const changed = json(disk.extensions) !== json(read?.extensions);
  if (changed && !step && json(state.extensions) !== json(read?.extensions)) throw new Error(extensionsConflict(state.pr));
  const taken = reconcilePasses(state, disk, read, selected);
  keepHuman(state, disk, { lineage: true, extensions: false });
  state.pending = mergePending(disk.pending, state.pending);
  if (changed) {
    state.extensions = structuredClone(Array.isArray(disk.extensions) ? disk.extensions : []);
    taken.push('extensions');
  }
  const index = isObject(state.index) ? state.index : (state.index = {});
  for (const [id, entry] of Object.entries(isObject(disk.index) ? disk.index : {})) {
    if (isFindingId(id) && isObject(entry) && !isObject(index[id])) index[id] = structuredClone(entry);
    else if (isObject(entry?.released) && index[id]?.mint === entry.mint) index[id].released = entry.released;
  }
  mergeIndex(state, disk, removed);
  if (Number.isSafeInteger(disk.idCounter) && disk.idCounter > (Number.isSafeInteger(state.idCounter) ? state.idCounter : 0)) state.idCounter = disk.idCounter;
  state.revision = Math.max(state.revision ?? 0, disk.revision ?? 0);
  return taken;
}

// Holds `state` to the repository `repo` of the command that writes it (writeLocalState): a record that names none
// takes `repo`, and one that names another throws. The unattended waiver's gate names its copy so too (waiver-stand.mjs
// readGate), so it weighs the owed reviews the write would merge in.
export function ownedBy(state, repo) {
  const want = repoName(repo ?? null);
  if (want === null) return;
  const named = repoName(state.repo ?? null);
  if (named === null) state.repo = want;
  else if (named !== want) throw new Error(`the review record of #${state.pr} this command built is ${named}'s, not ${want}'s: it records nothing`);
}

// Takes into `state` the entries owed on its repository that another repository's record of that number holds, in any
// folder of this project's records (recordFolders), as one written before the key does. Returns the marks to make once
// `state` is written (markMoved): each such entry, there, `moved` to its repository, in this project's own folder alone.
// A folder another remote's URL keys belongs to another checkout, where that repository may have no record to count the
// entry in, so its records are never written: their entries stay unmarked, and owedElsewhere skips them here by id. The
// order keeps a failed write from losing an entry: until its own record holds it, the other still owes it unmarked.
function adoptOwed(project, state, sources = undefined) {
  const target = repoName(state.repo ?? null);
  if (target === null) return [];
  const marks = [];
  for (const [at, dir] of recordFolders(project).entries()) {
    for (const { file: other, state: record } of filesIn(dir, state.pr, sources)) {
      if (repoName(record.repo ?? null) === target) continue;
      const ours = pendingOf(record).filter((entry) => !entry.moved && repoName(entry.repo ?? null) === target);
      if (!ours.length) continue;
      const ids = new Set(pendingOf(state).map((entry) => entry.id).filter(Boolean));
      state.pending = [...pendingOf(state), ...ours.filter((entry) => !entry.id || !ids.has(entry.id)).map(({ moved: _moved, ...entry }) => entry)];
      if (at === 0) marks.push({ other, record, ours, target });
    }
  }
  return marks;
}

// `state` as its next write would hold its owed entries, as a copy: adoptOwed's merge of the entries another
// repository's record owes for it, the one merge the writer makes, with no record written or marked. A record whose
// repository is unknown, and none at all, are returned as they are. What a gate weighs before a write, such as the
// unattended waiver's before `aidrian pr extend --verdict land` records (waiver-stand.mjs readGate), so the gate and
// the write never count an owed entry differently: by id, and an entry with no id always counts.
export function adoptedCopy(project, state, sources = undefined) {
  if (!isObject(state) || repoName(state.repo ?? null) === null) return state;
  const copy = { ...state, pending: pendingOf(state) };
  adoptOwed(project, copy, sources);
  return copy;
}

// Stamps this plugin's version on `state`, after a warning when one of `onDisk`, the records it replaces, names a newer one.
function stampVersion(state, onDisk) {
  let ours;
  try {
    ours = pluginVersion();
  } catch {
    return;
  }
  const newest = onDisk.map((record) => record?.pluginVersion).filter((each) => typeof each === 'string' && /^\d+\.\d+\.\d+$/u.test(each))
    .reduce((a, b) => (a === null || older(a, b) ? b : a), null);
  if (newest !== null && older(ours, newest)) {
    process.stderr.write(`warning: aidrian ${ours} is writing the review record of #${state.pr}, which aidrian ${newest} wrote last. ` +
      'Run one plugin version in every session on this pull request: an older one can miss what a newer one recorded.\n');
  }
  state.pluginVersion = ours;
}

// An id that tells two owed entries apart, even two made in the same millisecond.
export const entryId = () => `${process.pid}-${randomBytes(4).toString('hex')}`;

// One record marker's record, or null.
function decode(data, compressed, pr) {
  try {
    const bytes = Buffer.from(data, 'base64');
    const state = JSON.parse(compressed ? brotliDecompressSync(bytes, { maxOutputLength: MAX_RECORD }).toString('utf8') : bytes.toString('utf8'));
    return wellFormed(state, pr) ? { failures: {}, overrides: [], outcome: null, pending: [], ...state } : null;
  } catch {
    return null;
  }
}

// The lines that end `body`, last first, with the blank lines after them left out: where withRecord puts the marker.
function endLines(body) {
  const lines = body.split('\n').map((line) => line.trim());
  while (lines.length && lines.at(-1) === '') lines.pop();
  return lines.reverse();
}

const whole = (pattern) => new RegExp(`^${pattern.source}$`, 'u');
const ENDING = [[whole(STATE_BR), true], [whole(STATE), false]];

// The record a summary comment carries, or null: the newer of the record markers on the lines that end it, each a line
// of its own, compressed or plain. An older release's write keeps this release's compressed marker and appends its own
// plain one, so the body can end with both. A marker anywhere else, such as one quoted in free text, is not read.
// A check at the cap's identity, which `aidrian pr extend --check` names: its source, and for a bot's, the reviewer
// whose rounds it read, as `plan` or `bot:chatgpt-codex-connector[bot]`. A bot check an earlier version wrote, with no
// reviewer, is `bot`.
export const checkId = (entry) => (entry.reviewer ? `${entry.source}:${entry.reviewer}` : entry.source);

export function stateFromComment(body, pr) {
  if (typeof body !== 'string') return null;
  let found = null;
  for (const line of endLines(body)) {
    const [match, compressed] = ENDING.map(([pattern, br]) => [pattern.exec(line), br]).find(([each]) => each) ?? [null];
    if (!match) break;
    found = newer(found, decode(match[1], compressed, pr));
  }
  return found;
}

// The revision a held summary comment names on its last line, or null when it is not held.
export function heldRevision(body) {
  const match = typeof body === 'string' ? whole(HELD).exec(endLines(body)[0] ?? '') : null;
  return match ? Number(match[1]) : null;
}

// Why a held summary comment holds its record: `check` when its held line says a text check could not run, else `size`.
export const heldWhy = (body) => (typeof body === 'string' && endLines(body)[1] === CHECK_HELD_LINE ? 'check' : 'size');

// What a machine without the held record is told: the review step returns it as `incomplete`, and `aidrian pr extend`
// and `aidrian pr await-review` fail with it. `why` is the hold's cause (heldWhy), or `findings` when the pull request's
// copy, which is not private, holds `finding`, an open, blocking finding whose text this machine does not hold
// (readRecord); a caller that does not know it gets both size and check.
const HOLD_CAUSE = {
  size: () => ['too large for the pull request\'s comment', 'or wait until its next write fits the comment again'],
  check: () => ['because a text check could not run there', 'or wait until its checks run again'],
  findings: (finding) => [`and holds the open finding ${finding ?? 'with no id'}, whose text is on the machine that recorded it`, 'or wait until its review closes that finding'],
  undefined: () => ['too large for the pull request\'s comment or because a text check could not run there', 'or wait until its next write posts the record again'],
};
export const heldMessage = (pr, revision, why, finding = null) => {
  const [cause, wait] = (HOLD_CAUSE[why] ?? HOLD_CAUSE.undefined)(finding);
  return `the review record of #${pr} is at revision ${revision} on the machine that wrote it, ${cause}: continue the review on that machine, ${wait}. If that machine is gone, the Human deletes the review summary comment of #${pr}; the review then restarts from this machine's record, or from round 1 with none`;
};

// The repository record `state` names, as `owner/name`, when it is not `repo`, else null. This machine keeps one record
// a pull request number, so a checkout whose remotes name several repositories may hold another repository's record
// of the same number: a command on `repo` never builds on it.
export function otherRecordRepo(state, repo) {
  if (typeof state?.repo !== 'string' || state.repo === '' || typeof repo !== 'string' || repo === '') return null;
  const recorded = repoName(state.repo) ?? state.repo;
  return recorded === (repoName(repo) ?? repo) ? null : recorded;
}

// The refusal of a command on `repo` whose record of #`pr` names `recorded`, another repository: `what` says what the
// command signs off. `aidrian pr signoff --last` and the long form share it.
export const otherRecordMessage = (pr, recorded, repo, what) =>
  `the review record of #${pr} is for ${recorded}, not ${repo}: ${what} a record of ${repo} alone, and this machine holds none. ` +
  `Run \`aidrian pr review ${pr} --repo ${repo}\` so ${repo} has its own`;

// The record to build on: { state }, the newer of this machine's and the one the pull request's summary comment
// carries (an empty one when neither exists), or { held: revision, why } when the comment holds a record this machine's
// is older than, `why` its cause (heldWhy). `comments` are the pull request's comments as read; [] under `review.record: "local"`.
// `reading` is the forge's reading of the pull request (dispatch.mjs readReading), or a function that reads it, called
// only when the comment's copy is the newer record. On a reading that is not private (publish.mjs isPrivate), that copy
// is never built on: it gives this machine's record, or an empty one, its round count and its id counter as floors
// (restartFrom), or, when it holds an open, blocking finding of its own plan that this machine holds no text for, a hold:
// { held, why: 'findings', finding }, with `own`, this machine's record and the copy's security marks, for the delete.
// A caller that read no reading, such as a test of the record alone, builds on the copy as on a private one.
// With `ignoreOther`, this machine's record is left out when it names another repository than `repo` (otherRecordRepo).
// Every { state } also carries `local`, this machine's record file of that one read (or null), so a writer compares the
// revision the state was built from, and merges its owed entries, with no second read before its write.
export function readRecord(project, pr, comments, repo, reading = undefined, { ignoreOther = false } = {}) {
  const body = summaryComment(comments)?.body;
  const { state: read, sources } = withGitFacts(() => localSnapshot(project, pr, repo));
  const local = ignoreOther && otherRecordRepo(read, repo) ? null : read;
  // The local baseline is the exact read, even when a remote copy is selected.
  const written = local ? readOf(local) : null;
  const remote = ownCopy(stateFromComment(body, pr), repo);
  const held = remote ? null : heldRevision(body);
  if (held !== null && (local?.revision ?? 0) < held) return { held, why: heldWhy(body) };
  const chosen = newer(local, remote);
  if (!chosen || chosen !== remote) {
    // This machine's record is the newer one, and still takes the heads the copy says a residual judge's brief was
    // issued for, so a head takes one whatever machine asks (residual-filed.mjs).
    if (remote && chosen) keepStandIns(chosen, { residualBriefs: remote.residualBriefs });
    return { state: noteRead(project, chosen ?? emptyState(pr, repo), written, sources), local: read };
  }
  if (reading !== undefined && !isPrivate(typeof reading === 'function' ? reading() : reading)) {
    const own = widenMarks(local ?? emptyState(pr, repo), remote);
    const current = Array.isArray(remote.planNote?.current) ? remote.planNote.current : null;
    const finding = untextedBlocking(remote, local, current);
    if (finding) return { held: remote.revision ?? 0, why: 'findings', finding, own };
    return { state: noteRead(project, restartFrom(own, remote), written, sources), local: read };
  }
  // The private copy holds less than the record where a check withheld a string: that is filled from this machine's own
  // record. A machine with none fills from an empty one, so every finding of the copy is marked adopted.
  fillWithheld(remote, local ?? emptyState(pr, repo));
  // A Human entry this machine holds and the newer copy of the same review lacks was never read by the copy's writer,
  // since nothing takes one back: it is kept (record-merge.mjs keepHuman), as when a session on an older plugin posted
  // from its old-name file.
  if (local) {
    keepHuman(remote, local);
    // The copy never holds the evidence of full autonomy's stand-ins, so this machine's is kept, whatever review it is of.
    keepStandIns(remote, local);
  }
  return { state: noteRead(project, remote, written, sources), local: read };
}

// The pull request's comment copy `copy` as `repo`'s record, or null. The comment is that pull request's own, so a copy
// that names no repository is `repo`'s, and takes its name; one that names another repository, as a release before the
// key could post, is no record of `repo`'s: never built on, never written to the other's file.
function ownCopy(copy, repo) {
  if (!copy) return null;
  const named = repoName(copy.repo ?? null);
  if (named === null) return repoName(repo) === null ? copy : { ...copy, repo: repoName(repo) };
  return repoName(repo) === null || named === repoName(repo) ? copy : null;
}

// `own`, this machine's record, with the security mark of every finding it holds by id and mint mark that `copy`
// marks, as a copy: the mark only widens (findings.mjs tieTwins), and it is the one field a copy that is not private
// gives a finding this machine recorded, so the delete of a security finding's comment still reads it.
function widenMarks(own, copy) {
  const out = JSON.parse(JSON.stringify(own));
  const marked = new Set(recordedFindings(copy).filter((each) => each.security === true && isFindingId(each.id) && isMint(each.mint)).map((each) => `${each.id}:${each.mint}`));
  for (const finding of recordedFindings(out)) if (marked.has(`${finding.id}:${finding.mint}`)) finding.security = true;
  return out;
}

// The record a machine restarts from when the pull request's newer copy is not private: `own`, its own record, with the
// copy's revision, so its next write is the newer record, and three floors. The round count: a copy with more rounds adds
// its later rounds, each by its head and time alone (with its last-round flag and the quiet heads it moved from), so
// the round cap counts every round any machine spent. The id counter: the copy's when higher, so no id is minted twice.
// And the heads a residual judge's brief was issued for, so a head takes one (residual-filed.mjs).
// Nothing else of the copy is taken: every pass with no result of this machine's runs again.
export function restartFrom(own, copy) {
  const state = JSON.parse(JSON.stringify(own));
  state.revision = Math.max(state.revision ?? 0, copy.revision ?? 0);
  const theirs = Array.isArray(copy.rounds) ? copy.rounds.filter(isObject) : [];
  if (theirs.length > state.rounds.length) {
    state.rounds = [...state.rounds, ...theirs.slice(state.rounds.length).map((round) => ({
      head: round.head, at: round.at, ...(round.final === true ? { final: true } : {}), ...(Array.isArray(round.quiet) ? { quiet: round.quiet.filter(isObject).map(({ from, at }) => ({ from, at })) } : {}),
    }))];
  }
  if (Number.isSafeInteger(copy.idCounter) && copy.idCounter > (Number.isSafeInteger(state.idCounter) ? state.idCounter : 0)) state.idCounter = copy.idCounter;
  if (Array.isArray(copy.residualBriefs)) keepStandIns(state, { residualBriefs: copy.residualBriefs });
  return state;
}

// Notes `outcome` on this machine's record of `pr` without making it a newer record: its revision and write time stay,
// so a higher-revision posted copy still wins the next read. The review step's stop on a finding it holds no text for
// writes it, so the merge guard keeps refusing the head.
export function noteLocalOutcome(project, pr, repo, outcome) {
  return withReviewLocks(project, pr, repo, () => {
    const state = readLocalState(project, pr, repo) ?? emptyState(pr, repo);
    writeLocalState(project, state, { repo, preserveRevision: true, decide: () => noteOutcome(state, outcome) });
  });
}

// The newer of two records: the higher revision, which every write raises, then the later write. Every write first
// reads the newer of this machine's record and the pull request's, so a revision always builds on the newest one
// either side has seen. Nothing merges half of each, so a record never mixes two reviews.
export function newer(a, b) {
  if (!a) return b;
  if (!b) return a;
  if ((a.revision ?? 0) !== (b.revision ?? 0)) return (b.revision ?? 0) > (a.revision ?? 0) ? b : a;
  return String(b.updatedAt ?? '') > String(a.updatedAt ?? '') ? b : a;
}

// The summary comment's text: the lines a person reads, then the marker with the record. `post` is the write's post
// context (lib/review/publish.mjs postedCopy): the record goes on the pull request as its posted copy, and every line the
// record feeds is rendered from that copy, so a line shows nothing the copy lacks. The status, the plan line, its reasons,
// the engine, and the flows come from `plan`, the step's own.
export function summaryBody(state, plan, status, post = {}) {
  const planLines = [];
  if (plan) {
    planLines.push(`Head \`${plan.head.slice(0, 7)}\`, depth **${plan.depth}**, round ${state.rounds.length}.`);
    if (plan.reasons.length) planLines.push('', ...plan.reasons.slice(0, MAX_REASONS).map((reason) => `- ${clip(reason)}`));
    if (plan.reasons.length > MAX_REASONS) planLines.push(`- and ${plan.reasons.length - MAX_REASONS} more`);
    if (plan.engine) planLines.push(`${ENGINE_LINE}${plan.engine.name} (${clip(plan.engine.reason)})`);
  }
  const flowLines = (plan?.flows ?? []).map((flow) => {
    const signoff = state.signoffs[flow.id];
    const human = !flow.humanSigned ? 'needed' : signoff?.head === plan.head ? 'recorded (an audit entry, not proof)' : `recorded on \`${String(signoff?.head).slice(0, 7)}\` and kept: nothing since touches the flow`;
    return `- flow **${flow.id}**${flow.unspecified ? ' (unspecified: no invariants stated)' : ''}: ${flow.signed ? 'signed by its reviewer' : 'not signed'}${flow.signoff === 'human' ? `; Human sign-off ${human}` : ''}`;
  });
  return assemble({ header: summaryHeader(status), planLines, flowLines, outsideHead: plan?.head ?? null }, state, post);
}

// The emoji a summary header shows for a step's status (lib/review/run.mjs lists them): done, a fix to make, a wait on a
// person or a step, or a failure. Any other status, such as a record command's own (`waiver ...`, `extension ...`), gets ℹ️.
const STATUS_EMOJI = new Map([
  ...['received', 'none_needed'].map((status) => [status, '✅']),
  ['fix_required', '🛠️'],
  ...['dispatch', 'running', 'human_required', 'checks_pending', 'blocked_quota', 'round_limit', 'too_large', 'extension_check', 'extension_ask'].map((status) => [status, '⏸️']),
  ...['error', 'incomplete', 'stuck', 'unsatisfied', 'timed_out'].map((status) => [status, '⚠️']),
]);

// The summary's header for `status`, and the status a header names, in this layout or the one before the emoji
// (`### Review: <status>`), so a summary posted by either still refreshes under its status.
export const summaryHeader = (status) => `### ${STATUS_EMOJI.get(status) ?? 'ℹ️'} Review: ${status}`;
const HEADER = /^### (?:\S+ )?Review: (.*)$/u;
export const headerStatus = (line) => HEADER.exec(line)?.[1] ?? null;

// The record-fed lines, from the posted copy `copy`, and the summary's whole text around them.
function assemble({ header, planLines, flowLines, outsideHead }, state, post) {
  const { copy, withheld } = postedCopy(state, post);
  const open = isPrivate(post.reading);
  const lines = [header, '', ...planLines];
  const passes = Object.entries(isObject(copy.passes) ? copy.passes : {});
  if (passes.length) {
    lines.push('', '| Pass | Head | Findings | Open |', '| --- | --- | --- | --- |');
    for (const [id, result] of passes) lines.push(`| ${id} | \`${String(result.head ?? 'unknown').slice(0, 7)}\` | ${result.findings ?? 0} | ${result.open ?? 0} |`);
  }
  // With review.publish.summary "findings", each finding and its outcome, from the copy's finding index.
  if (post.publish?.summary === 'findings') lines.push(...findingsTable(copy, post));
  lines.push(...flowLines);
  if (isObject(copy.visual)) {
    const visual = copy.visual;
    const reviewed = visualReviewed(copy);
    const reason = reviewed ? ingestNote(visual.reason) : visual.reason;
    lines.push('', `- visual capture of \`${String(visual.head).slice(0, 7)}\`: ${visual.status}${visual.status === 'captured' ? ` (${visual.captured} of ${visual.of})` : `${reviewed ? `; ${REVIEWED_WITHOUT}` : ''}${reason ? ` (${clip(reason)})` : ''}`}; attach **${visual.mode}**${visual.visibility ? `, ${String(visual.visibility).toLowerCase()} repository` : ', visibility unknown'}${visual.error ? `; ${clip(visual.error)}` : ''}`);
  }
  lines.push(...outsideLines(copy, outsideHead, open));
  // The secondary sections fold into one Details block. GitHub renders the Markdown inside it only after a blank line,
  // and each section starts with one. No reader parses where they sit: refreshSummary reads only the plan-fed lines.
  const details = [...quotaLines(copy), ...ruledLines(copy), ...preExistingLines(copy), ...carriedLines(copy), ...extensionLines(copy), ...waiverLines(copy), ...delegationLines(copy)];
  const overrides = [...(Array.isArray(copy.overrides) ? copy.overrides : []), ...(open ? [] : overruleLines(copy))];
  if (overrides.length) details.push('', OVERRIDES_HEADING, ...overrides.map((each) => `- ${clip(each)}`));
  details.push('', CITATION_LINE);
  lines.push('', DETAILS_OPEN, ...details, '', DETAILS_CLOSE);
  return withRecord(lines, copy, withheld, post, state);
}

const DETAILS_OPEN = '<details><summary>Details</summary>';
const DETAILS_CLOSE = '</details>';

const OVERRIDES_HEADING = '**Overrides used:**';
const ENGINE_LINE = '- engine: ';
const CITATION_LINE = 'A citation shows the cited line exists, not that it proves the invariant; the independent reviewer challenges each one.';

// The overrulings of a copy that keeps no override line of theirs: the invariant, the head, and a judge's name.
function overruleLines(copy) {
  return (Array.isArray(copy.overrulings) ? copy.overrulings : []).filter(isObject)
    .map((each) => `${each.flow}/${each.invariant} overruled on \`${String(each.head).slice(0, 7)}\`${typeof each.by !== 'string' ? '' : each.by === JUDGE_RULING ? ' by a judge' : ` by ${each.by}`} (an audit entry, not proof)`);
}

// The one way a summary comment ends. Every visible line passes every text check, on every repository, or is left out
// and counted; the count shows as the withheld notice.
// Then the lines are escaped (publish.mjs escapeLines), with no line exempt, and only then does the engine add its own
// marker lines, in their fixed layout: the summary marker first, and last the record's marker, or, when that would pass
// BODY_LIMIT, the held line and the held marker with the record's revision. The budget measures the escaped body.
function withRecord(lines, copy, withheld, post, state) {
  const checker = post.checker ?? plainChecker();
  let hidden = withheld;
  // One element can hold a line break: the checks and the escaping read every line of the body as it will post.
  const checked = lines.flatMap((line) => String(line).split(/\r\n|[\n\r\v\f\u0085\u2028\u2029]/u)).map((line) => {
    const allowed = checker.allows(line);
    if (!allowed) hidden += 1;
    return { line, allowed };
  });
  // The Details tags show as a pair or not at all: a check that refuses one leaves the sections unwrapped, never a
  // block left open or a stray closer.
  const tag = (each) => each.line === DETAILS_OPEN || each.line === DETAILS_CLOSE;
  const wrapped = checked.filter(tag).every((each) => each.allowed);
  const shown = checked.filter((each) => each.allowed && (wrapped || !tag(each))).map((each) => each.line);
  if (hidden) shown.push('', `_${WITHHELD}: ${hidden} ${hidden === 1 ? 'value' : 'values'} of the review record are not shown on the pull request._`);
  const escaped = [SUMMARY_MARKER, ...escapeLines(shown)];
  const holdWith = (line) => [...escaped, line, `<!-- aidrian-review-state-held:${state.revision ?? 0} -->`].join('\n');
  const held = holdWith(HELD_LINE);
  // A check the copy or its lines needed that could not run, or a copy that lost what makes it a record, holds the
  // record on this machine rather than post one another machine would read as the review starting over.
  if (checker.failed) return holdWith(CHECK_HELD_LINE);
  if (!wellFormed(copy, state.pr) || copy.revision !== state.revision) return held;
  const record = `<!-- aidrian-review-state-br:${brotliCompressSync(Buffer.from(JSON.stringify(copy))).toString('base64')} -->`;
  const body = [...escaped, record].join('\n');
  return body.length <= BODY_LIMIT ? body : held;
}

export const isSummary = (body) => typeof body === 'string' && body.startsWith(SUMMARY_MARKER);

// The last summary comment among `comments`, as GitHub's REST API returns them, by a member of the repository, or null.
export const summaryComment = (comments) => (comments ?? []).filter((comment) => isSummary(comment.body) && isTrustedCommenter(comment)).at(-1) ?? null;

// The summary comment a write edits, or null to post a new one. A non-member edits the last one they wrote, which still
// supplies no record, so their steps keep one comment; everyone else edits the one readers take (summaryComment).
// `viewer()` gives the current gh user's login, and is asked only when a non-member's summary comment is there. A login
// it cannot give matches nobody, so no non-member's comment is edited for it; a member's is still attempted.
export function summaryToEdit(comments, viewer) {
  const outside = (comments ?? []).filter((comment) => isSummary(comment.body) && !isTrustedCommenter(comment));
  const login = outside.length ? currentLogin(viewer) : null;
  return (login && outside.filter((comment) => comment.user?.login === login).at(-1)) || summaryComment(comments);
}

// Edits `summary`, or posts when there is none or GitHub refuses the edit: a non-member with no comment of their own can
// edit no member's, and only GitHub knows who is one. The post supplies no record, and their next step edits it.
export function writeSummary(summary, edit, post) {
  if (!summary) return post();
  try {
    return edit(summary.id);
  } catch (error) {
    // gh's error ends with the status; the start of the message can quote the body, which may name one.
    if (!/\(HTTP 403\)\s*$/u.test(error?.message ?? '')) throw error;
    return post();
  }
}

function currentLogin(viewer) {
  try {
    return viewer?.() ?? null;
  } catch {
    return null;
  }
}

// The invariants evidence outside the tool closed on `head`, apart from the reviewers' verdicts: each approval by a named
// approver's review on the forge, and each acceptance by the Human. The login is in code, so the edited comment never
// mentions the approver again.
function outsideLines(copy, head, open) {
  const outside = copy.outside;
  if (!isObject(outside) || !head || !sameCommit(outside.head, head)) return [];
  const list = (key) => (Array.isArray(outside[key]) ? outside[key] : []).filter(isObject);
  const at = String(head).slice(0, 7);
  // A person's name shows only on a private repository's comment.
  const approver = (each) => (open && typeof each.login === 'string' ? ` by \`@${clip(each.login)}\`` : '');
  const accepter = (each) => (typeof each.by !== 'string' ? '' : each.by === JUDGE_RULING ? ' by a judge' : ` by ${clip(each.by)}`);
  const lines = [
    ...list('approvals').map((each) => `- ${clip(`${each.flow}/${each.invariant}`)}: approved${approver(each)} on \`${at}\`: ${clip(each.url ?? 'no review link')}`),
    ...list('acceptances').map((each) => `- ${clip(`${each.flow}/${each.invariant}`)}: accepted${accepter(each)} on \`${at}\` on outside evidence: ${clip(each.evidence ?? 'unknown')}${typeof each.reason === 'string' ? `: ${clip(each.reason)}` : ''} (an audit entry, not proof)`),
  ];
  return lines.length ? ['', '**Outside evidence:**', ...lines] : [];
}

const EXTRA_HEADING = '**Extra rounds:**';
// The decisions after which the cap stands.
const STOPS = new Set(['stopped', 'denied']);

// Who decided a check, in words, where its `by` is not already one.
const BY_WORDS = { mechanical: 'signals', catch_up: 'catch-up with the base branch', unattended: 'unattended rule', closing: 'closing-round rule' };

// Every check at the round cap, and who decided it: the signals, the judge, the Human, the ceiling, the unattended
// rule (a red flag under github.extraRounds "auto" and the unattended waiver), or full autonomy's closing round. A blank line,
// the heading, and one line per check; nothing when there is none. Its reasons and the Human's name show only where the
// copy holds them.
function extensionLines(copy) {
  const extensions = (Array.isArray(copy.extensions) ? copy.extensions : []).filter((entry) => isObject(entry) && entry.status !== 'new');
  if (!extensions.length) return [];
  const lines = ['', EXTRA_HEADING];
  for (const entry of extensions) {
    const who = entry.by === 'human' ? `the Human (${typeof entry.human?.by === 'string' ? `${entry.human.by}; ` : ''}an audit entry, not proof)` : entry.by ? `the ${BY_WORDS[entry.by] ?? entry.by}` : null;
    const reasons = (Array.isArray(entry.reasons) ? entry.reasons : []).slice(0, 3).map(clip);
    const at = entry.head ? ` on \`${String(entry.head).slice(0, 7)}\`` : '';
    const round = `${entry.source === 'bot' ? 'bot round' : 'round'} ${entry.round}`;
    // A decision over red flags names them, so a round granted past one says so on the pull request.
    const flags = entry.status !== 'judging' && entry.red_flags?.length ? ` (over red flags: ${[...new Set(entry.red_flags.map(flagName))].join(', ')})` : '';
    lines.push(`- ${round}${at}: ${entry.status}${who ? ` by ${who}` : ''}${reasons.length ? `: ${reasons.join('; ')}` : ''}${flags}`);
    // The cap stood on a fix no round reviewed: the Human sees it before merging. A plan round on that head since, after
    // a later grant, reviewed it. A bot's rounds are not in the record: a check at a later round of the same bot says it
    // reviewed since, and names the head it left unreviewed, if any, itself.
    const reviewed = entry.source === 'bot'
      ? extensions.some((each) => each.source === 'bot' && (each.reviewer ?? null) === (entry.reviewer ?? null) && each.round > entry.round)
      : (copy.rounds ?? []).some((each) => sameCommit(each.head, entry.unreviewed?.head));
    if (entry.unreviewed?.head && STOPS.has(entry.status) && !reviewed) {
      lines.push(`- fix head \`${String(entry.unreviewed.head).slice(0, 7)}\`, pushed after ${round} on \`${String(entry.unreviewed.from).slice(0, 7)}\`, is reviewed by no pass: the cap stopped the review before it`);
    }
  }
  return lines;
}

export const WAIVER_HEADING = '**Merge guard waivers:**';

// Every judge verdict recorded for the merge guard (`waivers`, lib/review/waiver.mjs): a blank line, the heading, and
// one line per entry; nothing when there is none. The judge's word, so each line says it is no proof. A reason shows
// only where the copy holds it.
// Who ruled comes from the entry's own `judge`, as an overrule's and an acceptance's `by` do: the judge named, or a
// marker the copy put in its place, whose words are written here and not taken from the copy (publish.mjs judgeName).
// An entry the copy says nothing of names nobody. The line said `by a judge` of every entry, whatever it held, which is
// false of a verdict the session recorded itself, and the one field a reader of a waiver reads is who ruled it.
const waiverJudge = (entry) => {
  if (typeof entry.judge !== 'string') return '';
  if (entry.judge === JUDGE_RULING) return ' by a judge';
  return entry.judge === SESSION_VERDICT ? ` by ${NO_JUDGE}` : ` by ${clip(entry.judge)}`;
};

export function waiverLines(copy) {
  const waivers = (Array.isArray(copy?.waivers) ? copy.waivers : []).filter(isObject);
  if (!waivers.length) return [];
  return ['', WAIVER_HEADING, ...waivers.map((entry) =>
    `- ${clip(entry.kind ?? 'unknown')} on \`${String(entry.head).slice(0, 7)}\`: ${clip(entry.verdict ?? 'unknown')}${waiverJudge(entry)}${typeof entry.reason === 'string' ? `: ${clip(entry.reason)}` : ''} (an audit entry, not proof)`)];
}

export const DELEGATION_HEADING = '**Round limit, left to the session:**';

// Every answer of the Human that left the ship decision at the round limit to the session (`delegations`,
// lib/review/delegation.mjs): a blank line, the heading, and one line per entry; nothing when there is none. The
// session's record of the Human's word, so each line says it is no proof. The issue and its URL show only where the copy
// holds them.
export function delegationLines(copy) {
  const delegations = (Array.isArray(copy?.delegations) ? copy.delegations : []).filter(isObject);
  if (!delegations.length) return [];
  return ['', DELEGATION_HEADING, ...delegations.map((entry) => {
    const issue = typeof entry.issue === 'string' ? ` as ${clip(entry.issue)}` : '';
    const url = typeof entry.url === 'string' ? ` (${clip(entry.url)})` : '';
    return `- \`${clip(String(entry.head).slice(0, 7))}\`: the Human left the ship decision to the session; findings filed${issue}${url} (an audit entry, not proof)`;
  })];
}

export const CARRIED_HEADING = '**Carried review:**';

// What carried to the outcome's head: a blank line, the heading, and one line for each; nothing while nothing did.
// The outcome a clean merge from the base branch carried (`outcome.carried_from`, lib/review/run.mjs) names the merge
// head, the base commit it merged in, and the reviewed head whose review it took; no reviewer ran on the merge head, so
// the line says so. A ruling of an earlier head that settles a dispute on this one (`disputes.items[].carried_from`)
// names the head it was made on.
export function carriedLines(state) {
  const outcome = isObject(state?.outcome) ? state.outcome : null;
  const short = (sha) => clip(String(sha).slice(0, 7));
  const lines = [];
  if (typeof outcome?.carried_from === 'string') {
    const merged = typeof outcome.carried_base === 'string' ? ` merges \`${short(outcome.carried_base)}\` from the base branch and` : ' is a clean merge from the base branch that';
    lines.push(`- head \`${short(outcome.head)}\`${merged} carries the review of \`${short(outcome.carried_from)}\`: no reviewer ran on it`);
  }
  const disputes = sameCommit(state?.disputes?.head, outcome?.head) && Array.isArray(state.disputes.items) ? state.disputes.items : [];
  for (const each of disputes) {
    if (typeof each?.carried_from === 'string') lines.push(`- the overrule of ${clip(each.flow)}/${clip(each.invariant)} on \`${short(each.carried_from)}\` carries to head \`${short(outcome.head)}\`: the change since touches nothing the flow covers`);
  }
  return lines.length ? ['', CARRIED_HEADING, ...lines] : [];
}

// A summary comment's text with `state` in place of the record it carried. It keeps only the lines the step's plan
// feeds, which no other writer holds: the status, the plan line and its reasons, the engine, and the flows. The header
// is written again from its status (summaryHeader), from a summary of either layout. Every block the record feeds is
// rendered again from the posted copy (assemble), the Outside evidence block while its head is the outcome's, so a
// string an earlier body showed does not survive this write.
export function refreshSummary(body, state, post = {}) {
  const lines = String(body).split('\n');
  const header = summaryHeader(lines.map(headerStatus).find((status) => status !== null) ?? 'unknown');
  const planLines = [];
  const at = lines.findIndex((line) => line.startsWith('Head `'));
  if (at !== -1) {
    planLines.push(lines[at]);
    // The plan block is the head line, then its reasons after a blank line, ending with the engine line, or the
    // engine line alone. A run of bullets that ends with no engine line is another block, such as the quota stops.
    if (lines[at + 1]?.startsWith(ENGINE_LINE)) planLines.push(lines[at + 1]);
    else if (lines[at + 1] === '') {
      let end = at + 2;
      while (lines[end]?.startsWith('- ') && !lines[end].startsWith(ENGINE_LINE) && !lines[end].startsWith('- flow **')) end += 1;
      if (lines[end]?.startsWith(ENGINE_LINE) && end > at + 2) planLines.push('', ...lines.slice(at + 2, end + 1));
    }
  }
  const flowLines = lines.filter((line) => line.startsWith('- flow **'));
  const outcome = isObject(state.outcome) ? state.outcome : null;
  return assemble({ header, planLines, flowLines, outsideHead: outcome?.head ?? null }, state, post);
}

// Writes `state`, already written to the state folder, to the pull request's summary comment, as the review step does,
// so another machine reads the same record. `io` is { comments(), post(body), edit(id, body), viewer() }, and `post`
// the write's post context (lib/review/publish.mjs postContext). With no summary comment to edit (summaryToEdit), or
// none this user may edit, it posts one under `status`. Returns the error message, or null.
export function publishState(state, io, status, post = {}) {
  try {
    const summary = summaryToEdit(io.comments(), io.viewer);
    writeSummary(summary, (id) => io.edit(id, refreshSummary(summary.body, state, post)), () => io.post(summaryBody(state, null, status, post)));
    return null;
  } catch (error) {
    return error.message;
  }
}

// The record's `passes` without the slice results no slice of the head can count again: for each reviewer with
// `slice:<reviewer>:` results, the live slices are the ones `splitPasses` makes for it from the plan's `slices` and the
// record's halved slices, and a result whose id is not live, or whose files differ from the live slice's, goes. Cross
// passes, every other pass, and every pass of the current plan (`keep`, its pass ids, such as a plan command's own
// partitions) stay; each round's open findings stay on its round entry. With no `slices` (the plan is not split),
// nothing goes. A result to go that has holds an attest kept (findings.mjs recordResult) stays with those alone until
// their release: with `files` null it counts for no slice, one whose id comes back included. The null is written out, so
// a machine that builds on the posted copy fills no file list from its own older result (publish.mjs fillWithheld). It
// keeps its `at`, since it is no newer recording: what another command records over that slice while the step runs
// replaces it (record-merge.mjs).
export function prunePasses(state, slices, keep = new Set()) {
  if (!Array.isArray(slices)) return state;
  const live = new Map();
  for (const [id, result] of Object.entries(state.passes)) {
    const reviewer = /^slice:(.+):[0-9a-f]{10}(?:\.[ab])*$/u.exec(id)?.[1];
    if (!reviewer || keep.has(id)) continue;
    if (!live.has(reviewer)) live.set(reviewer, new Map(splitPasses(reviewer, slices, { halved: state.halved ?? {} }).filter((pass) => pass.role === 'slice').map((pass) => [pass.id, JSON.stringify([...pass.files].sort())])));
    if (live.get(reviewer).get(id) === JSON.stringify(result.files ?? null)) continue;
    const carried = listOf(result.carried).filter((finding) => isObject(finding) && finding.attested && holdsMerge(finding));
    if (carried.length) state.passes[id] = { head: result.head, at: result.at, files: null, carried, ...(typeof result.settings === 'string' ? { settings: result.settings } : {}) };
    else delete state.passes[id];
  }
  return state;
}
