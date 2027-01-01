// The continuation store: the markers that carry a handoff brief from the session that wrote it to the session that
// resumes it, in `<state>/handoffs/.continue/` (docs/handoff.md#continue). `aidrian handoff check` stamps a brief that
// passed, the gate (lib/handoff-continue.mjs) arms it, and the hooks promote, take, and note it.
//   checked-<brief name>.json  { sha256, at }                                       the brief that passed the check
//   armed-<session>.json       { route, session, brief, slug, chain, sha256, publication, armed_at }
//   cancelled-<digest>.json    revokes one publication through promotion and delivery
//   ready-<session>.json       the armed marker, plus ended_at and host_pid          after the session ended by a clear
//   taken-<session>.json       the consumed ready marker; a receipt, never delivered again
//   from-<session>.json        { slug, chain, brief, route, parent, at }              the chain floor of a session;
//                              a background hop's adds { tree, done, stalls }, the progress it starts from;
//                              `parent`, the session that handed off, is optional, and only the snapshot reads it
//   started-<session>.json     { sha256, slug, brief, chain, id, session, name, cwd, at } a background start it made;
//                              `asked`, the model and effort it asked for, is optional, and only the host adapter's
//                              `readAsked` reads it: it never decides whether the record holds
// A project run's start (lib/project-run-gate.mjs) starts a session from no brief: its floor's `brief` is null, and its
// start record has `sha256` and `brief` null and `project`, { run, issue, attempt }, in their place.
//   claim-<session>.json       { at, kept, starting, claimId }   a gate run's claim on starting a session for it (claimStart),
//                              written before the host starts anything and removed once the start record is there
//   claim-<claimId>.settled.json   an exact-owner cleanup receipt after a conclusive start and failed release
//   continued-<sha256>.md      the bytes of a brief that passed, as the background session it started reads them
//   ending-<session>.json      { shell, id, next, host_pid | own, at }   a session that ends itself once its turn ends,
//                              so the terminal of the shell `shell` opens the background session `id`, whose full id is
//                              `next` or null; an attended one by its host process, a background one as the session `own`,
//                              whose `shell` is null when no terminal follows it: it then only stops, once `id` started
//   follow-<session>.json      { shell, at }   a background session the terminal of the shell `shell` follows, written
//                              when the session before it ended itself (lib/terminal-replace.mjs)
//   stopping-<session>.json    { at }   the last hop's helper is about to stop the session (noteStopping), so no gate
//                              of that session starts a session meanwhile (lib/session-start-gate.mjs)
//   review-<session>.json      { seen, at }   the formal workflow obligations that session was already told about
//                              (lib/continuation.mjs), so a host that supplies the same evidence again, after its own
//                              process restarted, does not send the session back for the same obligation twice
//   dispatch-<session>.json    { sent, at }   the dispatches that session was already told about (lib/continuation.mjs),
//                              each the child session and the handoff file its brief named, so the brief a session
//                              issued is still named after a compaction dropped it and after the host's process
//                              restarted, and a newer dispatch's send-back names the ones it may supersede
//   worktree-<session>.<hash>.json  { session, worktree, at }   a task worktree `aidrian worktree new` made in that
//                              session (lib/worktree.mjs), one file each, named by the first 12 hex digits of the
//                              sha256 of its path; a session no Human attends writes it as its own (lib/unattended-write.mjs)
// A floor may be filed under the short id a host prints for a session before it lists the session's full id: readFrom
// takes it for every session id that starts with it, and the highest of those and the session's own wins. A floor of
// route `background` marks a session no Human attends (startedInBackground).
// A subagent may write none of them (lib/handoff-guard.mjs), so the store's own rules keep a stray file harmless:
// every write is a temporary file and a rename; every read refuses a symlink, a file another user owns, a wrong shape,
// and a time outside its window, on the recorded field and on the file's own modification time, in the past or the
// future; and a store that resolves inside a checkout of the repository, as with `state.dir` set to a folder in it, or
// whose state, handoffs, or store folder another user owns or every user may write, is never written or read.
// No function throws on a missing folder; a read returns null for anything it cannot use.

import { createHash, randomBytes } from 'node:crypto';
import { closeSync, fstatSync, linkSync, lstatSync, mkdirSync, opendirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { CONTINUE_ROUTES } from './config-schema.mjs';
import { checkDeadline } from './deadline.mjs';
import { checkoutHolding, foldCase, foreignFile, isObject, NO_FOLLOW, processUid, readOwnFile, resolvedPath, SESSION_ID, SESSION_PART } from './fs.mjs';
import { withLocks } from './jsonl.mjs';

// A session id that may name a file, and the own-file reader, both in lib/fs.mjs, a leaf every store of the plugin's
// own records can load; this module is where the rest of the plugin asks for them.
export { readOwnFile, SESSION_ID };

// How the compact route's `fallback:` line begins when the request may have reached the host, so the session may still
// compact (handoff-continue.mjs compactLines); the session-handoff skill's continue step ends the turn on it, and the
// session-length reminder defers to that step.
export const MAY_HAVE_COMPACTED = 'the host may have compacted this session';
// The sentence the background route's `fallback:` line ends with when a session other than this one may own the work:
// one it started, one it may have started, or a start it cannot rule out (handoff-continue.mjs). The session-handoff
// skill ends the turn on it, so this session never keeps working beside that one.
export const OWNED_ELSEWHERE = 'Another session may own this work, so this session does not go on with it.';
// The one slug pattern of every route, held at the gate and on every read.
export const SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/u;
// The name of a brief the gate takes: `<UTC date>-<slug>.md`.
export const BRIEF_FILE = /^(\d{4}-\d{2}-\d{2})-(.+)\.md$/u;
// A brief this size or larger is never read, at the gate or at delivery.
export const BRIEF_CAP = 256 * 1024;
// How long after its session ended a ready marker may be taken.
export const READY_WINDOW = 10 * 1000;
// Whether `text`, a path, holds a character that could end or forge a line in what a session reads: a C0 or C1 control,
// or a Unicode line or paragraph separator. Such a path is never armed, delivered, or printed.
export const hasControl = (text) => /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(String(text));
// A marker file larger than this is never read: the store's own markers are a few hundred bytes, and a hook may read
// one each step of its wait.
export const MARKER_CAP = 64 * 1024;
const SHA256 = /^[0-9a-f]{64}$/u;
const DAY = 24 * 60 * 60 * 1000;
// How long a start record holds: a gate run reads the session it started for a day after the start.
const STARTED_AGE = DAY;
// How long a request to end a host process holds: the turn that ran the gate ends well inside it.
export const ENDING_WINDOW = 30 * 60 * 1000;
// How long a request that names a session's own id holds: as long as the start record of the session that took its
// work, so a turn that waited on a question or a permission prompt still ends the session once it ends.
export const OWN_ENDING_WINDOW = STARTED_AGE;
// How long a record that a terminal follows a background session holds: a hop's session rarely runs longer.
export const FOLLOW_AGE = 12 * 60 * 60 * 1000;
// How long each kind of file lives: a read past it ignores the file, and the sweep deletes it.
const AGES = { cancelled: 2 * DAY, armed: DAY, ready: DAY, checked: DAY, tasks: DAY, taken: DAY, started: STARTED_AGE, claim: Infinity, from: 30 * DAY, gone: 30 * DAY, continued: 30 * DAY, ending: OWN_ENDING_WINDOW, stopping: DAY, follow: FOLLOW_AGE, worktree: 30 * DAY, review: DAY, judge: DAY, draft: DAY, handback: DAY, dispatch: DAY };
const KIND = /^(cancelled|armed|ready|checked|tasks|taken|started|claim|from|gone|continued|ending|stopping|follow|worktree|review|judge|draft|handback|dispatch)-/u;
// The highest chain a floor may hold. A floor is never read against session.handoff.maxChain: a floor above the limit of
// the config that reads it is stricter, never void, so a lower maxChain in a worktree cannot drop it.
export const CHAIN_CEILING = 10_000;
// A short id a floor may be filed under: what a host prints before its listing names the session's full id.
const SHORT_FROM = /^from-([0-9A-Za-z][0-9A-Za-z-]{3,63})\.json$/u;
const SHORT_FOLLOW = /^follow-([0-9A-Za-z][0-9A-Za-z-]{3,63})\.json$/u;
// A session name the say line prints in single quotes, and a started marker keeps: no quote, `$`, `;`, or other
// character a shell reads inside them.
export const PLAIN_NAME = /^[\w .@:\u00b7-]{1,100}$/u;
// A permission mode a start record names: a word.
const MODE = /^[A-Za-z]{1,32}$/u;
// The names of the files the store writes, and of its temporary files: the sweep deletes nothing else.
const BRIEF_PART = String.raw`\d{4}-\d{2}-\d{2}-[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.md`;
const STORE_FILE = new RegExp(String.raw`^(?:(?:(?:armed|ready|taken|tasks|started|claim|from|gone|ending|stopping|follow|review|judge|draft|handback|dispatch)-${SESSION_PART}|cancelled-[0-9a-f]{64}|claim-[0-9a-f]{32}\.settled|checked-${BRIEF_PART}|(?:taken-${SESSION_PART}\.\d+|worktree-${SESSION_PART})\.[0-9a-f]{12})\.json|continued-[0-9a-f]{64}\.md)$`, 'u');
// The names of the files whose forgery would arm or deliver a continuation, or grant a session a worktree to write:
// lib/handoff-guard.mjs refuses a subagent's write of one in any folder it cannot place.
export const ARMING_FILE = new RegExp(String.raw`^(?:(?:(?:armed|ready|taken|gone|started|claim)-${SESSION_PART}|cancelled-[0-9a-f]{64}|claim-[0-9a-f]{32}\.settled|checked-${BRIEF_PART}|(?:taken-${SESSION_PART}\.\d+|worktree-${SESSION_PART})\.[0-9a-f]{12})\.json|continued-[0-9a-f]{64}\.md)$`, 'u');
const TEMPORARY = /^\.(.+)\.\d+\.[0-9a-f]{12}\.tmp$/u;

// `<state>/handoffs/.continue`: the folder of the store, as a subagent's writes are guarded against it.
export const storePath = (state) => path.join(state, 'handoffs', '.continue');

// The slug of a brief's file name: its part after the date, or the name without `.md` when it has no date.
export function slugOf(name) {
  const base = path.basename(String(name));
  return BRIEF_FILE.exec(base)?.[2] ?? base.replace(/\.md$/u, '');
}

// The number of continuations in a row session.handoff.maxChain allows: Infinity for "unlimited", where only the
// background route's progress check (lib/handoff-continue.mjs) bounds a chain.
export const chainLimit = (maxChain) => (maxChain === 'unlimited' ? Infinity : maxChain);

// The store of the state folder `state`: { dir, handoffs, maxChain, uid, refused }. `dir` is the real path of the
// store's folder. `refused` says why no marker may be written or read there, or is null: the store's folder is a
// symlink; it resolves inside one of `checkouts`, compared in the case the disk folds to, since a real path keeps the
// case it was spelled in, or `checkouts` is null, as when git could not list them; or `state`, its handoffs folder, or the store's folder is owned by another user than `uid` or
// writable by every user, where the system has user ids. A folder its group may write passes: a umask of 002 is common. A folder not made yet passes,
// and the store makes its own folder for its owner alone. `maxChain` is session.handoff.maxChain, as chainLimit reads
// it, which bounds the chain of an armed or ready marker; a chain floor or a start record is bounded by CHAIN_CEILING
// alone. `uid` is this process's user, null where the system has none, and every read refuses a marker or a brief
// another user owns.
export function openStore(state, { checkouts = [], maxChain, uid = processUid() }) {
  const handoffs = path.join(state, 'handoffs');
  const real = resolvedPath(storePath(state));
  const checkout = real && Array.isArray(checkouts) && checkoutHolding(real, checkouts);
  let refused = null;
  if (real === null) refused = `the continuation store ${storePath(state)} is behind a broken symlink`;
  else if (!Array.isArray(checkouts)) refused = `git could not list the checkouts of the repository, so no continuation marker is kept in ${real}, which may be inside one`;
  else if (isLink(storePath(state))) refused = `the continuation store ${storePath(state)} is a symlink, and no continuation marker is kept behind one`;
  else if (checkout) refused = `the continuation store ${real} is inside the checkout ${checkout}, where no continuation marker is kept; move state.dir out of the repository`;
  else {
    const loose = [state, handoffs, storePath(state)].map((dir) => [dir, looseFolder(dir, uid)]).find(([, why]) => why);
    if (loose) refused = `the folder ${loose[0]} of the continuation store ${loose[1]}, so no continuation marker is kept there; make it the user's own, writable by that user alone`;
  }
  return Object.freeze({ dir: real ?? storePath(state), handoffs, maxChain: chainLimit(maxChain), uid, refused });
}

// Why the folder `dir` cannot hold the store, or null: another user than `uid` owns it, or every user may write it.
// Both checks hold only where the system has user ids: Windows has none, and Node reports its writable folders with the
// other-write bit set, so there the mode tells nothing.
// A folder that is not there, or cannot be read, gives null: the store's own checks then refuse what they cannot read.
// lib/project-run.mjs runPlace holds a project run's folders to it too, and lib/session-folder.mjs holds its state folder,
// and every folder above it, to a stricter rule (heldFolder).
export function looseFolder(dir, uid) {
  if (!Number.isInteger(uid)) return null;
  let stat;
  try {
    stat = statSync(dir);
  } catch {
    return null;
  }
  if (foreignFile(stat, uid)) return `is owned by another user (uid ${stat.uid})`;
  if ((stat.mode & 0o002) !== 0) return 'is writable by every user';
  return null;
}

function isLink(file) {
  try {
    return lstatSync(file).isSymbolicLink();
  } catch {
    return false;
  }
}

// The brief at `file` as the gate and the delivery take it: { path, bytes, mtimeMs } when its real path is a regular
// file right inside the store's handoffs folder, not a symlink, owned by the store's user, named by BRIEF_FILE, and
// under BRIEF_CAP, all checked before it is read; else { problem }. The bytes are read once, from the file that was checked.
export function readContainedBrief({ handoffs, uid }, file) {
  const place = briefPlace(handoffs, file);
  if (place.problem) return place;
  let fd;
  try {
    fd = openSync(place.path, NO_FOLLOW);
    const stat = fstatSync(fd);
    if (!stat.isFile()) return { problem: 'is not a regular file' };
    if (foreignFile(stat, uid)) return { problem: `is owned by another user (uid ${stat.uid}), and the gate reads no brief of another user` };
    if (stat.size >= BRIEF_CAP) return { problem: `is ${stat.size} bytes, and the gate reads no brief of ${BRIEF_CAP} bytes or more` };
    return { path: place.path, bytes: readFileSync(fd), mtimeMs: stat.mtimeMs };
  } catch (error) {
    return { problem: error.code === 'ENOENT' ? 'does not exist' : `cannot be read (${error.code ?? 'unreadable'})` };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

// { path } when `file` is a regular file and no symlink, the folder of its real path is the `handoffs` folder, and its
// name is a brief's; else { problem }.
function briefPlace(handoffs, file) {
  try {
    const stat = lstatSync(file);
    if (stat.isSymbolicLink()) return { problem: 'is a symlink' };
    if (!stat.isFile()) return { problem: 'is not a regular file' };
    const real = realpathSync(file);
    if (!sameFolder(path.dirname(real), handoffs)) return { problem: `is not in ${handoffs}` };
    if (!BRIEF_FILE.test(path.basename(real))) return { problem: 'is not named <UTC date>-<slug>.md' };
    return { path: real };
  } catch (error) {
    return { problem: error.code === 'ENOENT' ? `does not exist, or ${handoffs} does not` : `cannot be read (${error.code ?? 'unreadable'})` };
  }
}

// Whether the real folder `real` is the folder `dir`, by identity: the same device and inode, which every spelling of
// one folder shares. A real path keeps the letter case it was given, so on a disk that folds case two spellings of one
// folder differ as text. Where the disk reports no inode, as some Windows disks do, the real paths compare in the case
// the disk folds to.
function sameFolder(real, dir) {
  const [one, other] = [statSync(real, { bigint: true }), statSync(dir, { bigint: true })];
  if (one.dev !== other.dev) return false;
  if (one.ino !== 0n || other.ino !== 0n) return one.ino === other.ino;
  return foldCase(real) === foldCase(realpathSync(dir));
}

// Whether `t` is a time no later than `now` and at most `window` before it.
// Whether the time `t` is within `window` before `now`, and at most `skew` after it, for a clock that moved meanwhile.
export const fresh = (t, now, window, skew = 0) => Number.isFinite(t) && t - now <= skew && now - t <= window;
const whole = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;
// A process id the plugin may name: never 0 or 1, and within the range a pid takes.
export const isPid = (value) => Number.isInteger(value) && value > 1 && value < 2 ** 31;
const sessionFile = (kind, session) => (typeof session === 'string' && SESSION_ID.test(session) ? `${kind}-${session}.json` : null);

// Whether `brief` is an absolute path to a brief of `slug`.
const briefOf = (brief, slug) => typeof brief === 'string' && path.isAbsolute(brief) && !brief.includes('\0')
  && BRIEF_FILE.test(path.basename(brief)) && slugOf(brief) === slug;

function isArmed(value, maxChain) {
  return isObject(value) && (value.publication === undefined || isStartClaimId(value.publication))
    && CONTINUE_ROUTES.includes(value.route) && value.route !== 'none' && typeof value.session === 'string'
    && SESSION_ID.test(value.session) && typeof value.slug === 'string' && SLUG.test(value.slug) && whole(value.chain, 0, maxChain)
    && typeof value.sha256 === 'string' && SHA256.test(value.sha256) && briefOf(value.brief, value.slug) && Number.isFinite(value.armed_at);
}

const isReady = (value, maxChain) => isArmed(value, maxChain) && Number.isFinite(value.ended_at) && isPid(value.host_pid);

// A floor's progress, which only the background route records: the tree of the brief's branch (null when git could not
// say), the Done items the brief held, and how many hops in a row before it showed neither moving.
const isProgress = (value) => (value.tree === null || (typeof value.tree === 'string' && /^[0-9a-f]{40,64}$/u.test(value.tree)))
  && whole(value.done, 0, CHAIN_CEILING) && whole(value.stalls, 0, CHAIN_CEILING);
const noProgress = (value) => value.tree === undefined && value.done === undefined && value.stalls === undefined;

// The progress a chain floor read from the store records, { tree, done, stalls }, or null when it records none, or a
// shape this version does not read, such as an earlier one's: the floor's chain and route still hold, and the progress
// check counts from 0 again.
export const floorProgress = (floor) => (floor && !noProgress(floor) && isProgress(floor) ? { tree: floor.tree, done: floor.done, stalls: floor.stalls } : null);

// Whether a chain floor can record a hop to `chain` with `done` Done items: both at most CHAIN_CEILING. The background
// route asks it before it starts a session, since a floor it cannot record stops the session it started.
export const floorFits = ({ chain, done = 0 }) => whole(chain, 0, CHAIN_CEILING) && whole(done, 0, CHAIN_CEILING);

// A chain floor as the store reads it: its progress fields are not read here (floorProgress), so a floor whose progress
// has another shape still holds its chain and route. Its brief is the absolute path of a brief of its slug, or null for
// a session a project run started from no brief.
const isFrom = (value) => isObject(value) && CONTINUE_ROUTES.includes(value.route) && typeof value.slug === 'string'
  && SLUG.test(value.slug) && whole(value.chain, 0, CHAIN_CEILING) && (value.brief === null || briefOf(value.brief, value.slug)) && Number.isFinite(value.at);

// The run, issue key, and attempt of a project run's start, as lib/project-run.mjs holds them. Kept here, since that
// file imports this one; test/project-start-guard.test.mjs holds the copies equal.
export const RUN_PART = /^[a-z0-9][a-z0-9-]{0,63}$/u;
export const ISSUE_PART = /^(?:[A-Z][A-Z0-9]{0,15}-)?[1-9][0-9]{0,8}$/u;
const isProjectStart = (value) => isObject(value) && Object.keys(value).length === 3 && typeof value.run === 'string' && RUN_PART.test(value.run)
  && typeof value.issue === 'string' && ISSUE_PART.test(value.issue) && whole(value.attempt, 1, 100);

// What a start record holds of what it started from: a checked brief, by its sha256 and path; or, for a project run's
// start, no brief and the run, issue, and attempt.
const startedFrom = (value) => (value.project === undefined
  ? typeof value.sha256 === 'string' && SHA256.test(value.sha256) && briefOf(value.brief, value.slug)
  : value.sha256 === null && value.brief === null && isProjectStart(value.project));

const isStarted = (value) => isObject(value) && typeof value.slug === 'string' && SLUG.test(value.slug) && startedFrom(value)
  && whole(value.chain, 0, CHAIN_CEILING)
  && typeof value.id === 'string' && SESSION_ID.test(value.id) && (value.session === null || (typeof value.session === 'string' && SESSION_ID.test(value.session)))
  && (value.name === null || (typeof value.name === 'string' && PLAIN_NAME.test(value.name)))
  && typeof value.cwd === 'string' && path.isAbsolute(value.cwd) && !hasControl(value.cwd) && Number.isFinite(value.at)
  && (value.mode === undefined || value.mode === null || (typeof value.mode === 'string' && MODE.test(value.mode)));

const isChecked = (value) => isObject(value) && typeof value.sha256 === 'string' && SHA256.test(value.sha256) && Number.isFinite(value.at);

// A review note's obligations: the formal workflow obligations the session was already told about
// (lib/continuation.mjs). `seen` holds at most OBLIGATION_CAP of them, oldest first, and nothing but the three fields
// that name one, so no brief, repository or reviewer name ever reaches the store.
export const OBLIGATION_CAP = 8;
// The head each kind of obligation may carry, and the only list of the kinds. This guard is the whole contract: the
// obligation reader (lib/continuation.mjs obligationOf) builds `{ kind, pr, head }` and asks this about it rather than
// repeating a head test of its own, so the two holders of the contract are one and cannot drift.
//
// The grammar is per kind, not one grammar for all of them. `judge` takes the 40 or 64 hex a judge mark's own grammar
// admits (lib/review/judge-mark.mjs MARK); `dispatch` and `running` keep 40. Widening `dispatch` would change the
// shipped owed walk, where `obligationOf`'s refusal sits above the per-pull-request supersession
// (lib/dispatch-owed.mjs): a 64-hex `dispatch_owed` row is invisible there today, and widened it would be returned,
// refused again by the review-loop check's own 40-hex step test, and so mask every other owed row of that session
// until it left the day's window, in silence. test/dispatch-owed.test.mjs holds that.
//
// `draft` carries no head at all, `null`: a pull request is opened once, so the pull request alone names the draft a
// session owes a review (lib/dispatch-owed.mjs draftObligation), and a head it never read would be a claim of nothing.
const HEAD_40 = /^[a-f0-9]{40}$/u;
const HEAD_40_OR_64 = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/u;
const OBLIGATION_HEADS = Object.freeze({ dispatch: HEAD_40, running: HEAD_40, judge: HEAD_40_OR_64, draft: null });
export const OBLIGATION_KINDS = Object.freeze(Object.keys(OBLIGATION_HEADS));
export const isObligation = (value) => isObject(value) && Object.keys(value).length === 3
  && typeof value.kind === 'string' && Object.hasOwn(OBLIGATION_HEADS, value.kind)
  && Number.isSafeInteger(value.pr) && value.pr > 0
  && (OBLIGATION_HEADS[value.kind] === null ? value.head === null
    : typeof value.head === 'string' && OBLIGATION_HEADS[value.kind].test(value.head));
// A note of obligations, of the kinds `kinds` and no others. The kind set is part of each note's own shape, not left
// to its callers: the two notes exist so that neither obligation can starve the other at the cap
// (scripts/hook-stop.mjs stops each read at its own note's), and a write of the wrong kind into either note would
// recreate exactly that starvation, quietly, by spending one note's entries on the other's obligations. So a
// misdirected write fails closed here instead. Every kind of OBLIGATION_KINDS belongs to exactly one note, which
// test/continuation.test.mjs holds by asking both guards about each kind, so a kind added to no note is refused by
// both rather than silently sharing one.
const noteOf = (kinds) => (value) => isObject(value) && Number.isFinite(value.at) && Array.isArray(value.seen)
  && value.seen.length > 0 && value.seen.length <= OBLIGATION_CAP
  && value.seen.every((each) => isObligation(each) && kinds.includes(each.kind));
const isReviewNote = noteOf(['dispatch', 'running']);
const isJudgeNote = noteOf(['judge']);
const isDraftNote = noteOf(['draft']);

// The obligations `session` was already told about in the last day, as { seen, at }, or null when the store holds none
// it can use (readMarker). A note that cannot be read suppresses nothing: the obligation is owed again.
export const readReviewNote = (store, session, { now = Date.now() } = {}) =>
  readMarker(store, sessionFile('review', session), { now, field: 'at', shape: isReviewNote });

// Records `seen`, the obligations `session` has been told about, over the note written before. Returns the file, or
// null when the store is refused or the obligations have a wrong shape.
export function noteReview(store, session, seen, { now = Date.now() } = {}) {
  const value = { seen: seen.slice(-OBLIGATION_CAP), at: now };
  return isReviewNote(value) ? writeMarker(store, sessionFile('review', session), value) : null;
}

// The judge obligations `session` was already told about, in a note of its own, `judge-<session>.json`, beside the
// review note and under the same rules: one day, the same cap, and a note it cannot read suppresses nothing. Its shape
// is the review note's but for the kinds it takes, which are the judge kind alone. One note each, because the Stop hook stops a read entirely once a note holds OBLIGATION_CAP entries
// (scripts/hook-stop.mjs): sharing a note would let either obligation silence the other's reminder outright, and would
// let one kind's entries evict the other's, where an evicted entry reads as never told and comes back in a circle.
export const readJudgeNote = (store, session, { now = Date.now() } = {}) =>
  readMarker(store, sessionFile('judge', session), { now, field: 'at', shape: isJudgeNote });

// Records `seen`, the judge obligations `session` has been told about, over the note written before. Returns the file,
// or null when the store is refused or the obligations have a wrong shape.
export function noteJudge(store, session, seen, { now = Date.now() } = {}) {
  const value = { seen: seen.slice(-OBLIGATION_CAP), at: now };
  return isJudgeNote(value) ? writeMarker(store, sessionFile('judge', session), value) : null;
}

// The drafts `session` was already told it owes a review, in `draft-<session>.json`, by the judge note's rules and for
// the judge note's reason: a note of its own, so neither reminder spends the other's cap.
export const readDraftNote = (store, session, { now = Date.now() } = {}) =>
  readMarker(store, sessionFile('draft', session), { now, field: 'at', shape: isDraftNote });

export function noteDraft(store, session, seen, { now = Date.now() } = {}) {
  const value = { seen: seen.slice(-OBLIGATION_CAP), at: now };
  return isDraftNote(value) ? writeMarker(store, sessionFile('draft', session), value) : null;
}

// The merge hand-back watermark of `session`, in `handback-<session>.json`, as { file, offset, at }: the log file and
// the byte offset where the read of the last settled stop that judged the session's rows stopped, on a host that reads
// no transcript (lib/dispatch-owed.mjs handBackActions `cursor`), so no row that began before it is judged twice. It
// lives a day, as the rows do. A note that cannot be read is null, which judges again, once, what the day still holds.
export const isHandBackCursor = (value) => isObject(value) && Object.keys(value).length === 2
  && typeof value.file === 'string' && /^\d+:\d+:\d+$/u.test(value.file) && Number.isSafeInteger(value.offset) && value.offset >= 0;
const isHandBackNote = (value) => isObject(value) && Object.keys(value).length === 3 && Number.isFinite(value.at)
  && isHandBackCursor({ file: value.file, offset: value.offset });
export const readHandBackNote = (store, session, { now = Date.now() } = {}) =>
  readMarker(store, sessionFile('handback', session), { now, field: 'at', shape: isHandBackNote });

export function noteHandBack(store, session, cursor, { now = Date.now() } = {}) {
  if (!isHandBackCursor(cursor)) return null;
  const value = { file: cursor.file, offset: cursor.offset, at: now };
  return isHandBackNote(value) ? writeMarker(store, sessionFile('handback', session), value) : null;
}

// A dispatch note's records: the dispatches the session was already told about (lib/continuation.mjs). `sent` holds at
// most DISPATCH_CAP of them, oldest first, and nothing but the two fields that name one: the child session, and the
// absolute path of the handoff file the brief named, which the dispatcher wrote itself. No prompt, role, repository or
// report text ever reaches the store. A path this long is already the most the brief parser reads (lib/brief-markers.mjs),
// so the whole note stays well under MARKER_CAP.
export const DISPATCH_CAP = 8;
export const MARKER_PATH_CAP = 4096;
export const isSent = (value) => isObject(value) && Object.keys(value).length === 2
  && typeof value.child === 'string' && SESSION_ID.test(value.child)
  && typeof value.marker === 'string' && value.marker.length > 0 && value.marker.length <= MARKER_PATH_CAP
  && path.isAbsolute(value.marker) && !value.marker.includes('\0') && !hasControl(value.marker);
const isDispatchNote = (value) => isObject(value) && Number.isFinite(value.at) && Array.isArray(value.sent)
  && value.sent.length > 0 && value.sent.length <= DISPATCH_CAP && value.sent.every(isSent);

// The dispatches `session` was already told about in the last day, as { sent, at }, or null when the store holds none
// it can use (readMarker). A note that cannot be read names nothing: the dispatch is named again.
export const readDispatchNote = (store, session, { now = Date.now() } = {}) =>
  readMarker(store, sessionFile('dispatch', session), { now, field: 'at', shape: isDispatchNote });

// Records `sent`, the dispatches `session` has been told about, over the note written before. Returns the file, or
// null when the store is refused or a record has a wrong shape.
export function noteDispatch(store, session, sent, { now = Date.now() } = {}) {
  const value = { sent: sent.slice(-DISPATCH_CAP), at: now };
  return isDispatchNote(value) ? writeMarker(store, sessionFile('dispatch', session), value) : null;
}

// The marker in the file `name` of the store, or null: when the store is refused, the file is missing, a symlink, no
// regular file, owned by another user, or larger than MARKER_CAP, its modification time or `value[field]` is outside
// `window`, or `shape` refuses it.
const readMarker = (store, name, ask) => lookMarker(store, name, ask).value;

// readMarker's answer as { value, unread }, where `unread` tells, of a null `value`, a file that may hold a marker from
// none: true when the store is refused, the name is no marker's, or a file is there and gives none; false when no file
// is there, or its time or `value[field]` is older than `window`, as the sweep removes such a one. `skew` is how far
// after `now` a time may be and still count, as fresh reads it.
function lookMarker(store, name, { now, field, window = AGES[KIND.exec(name)?.[1]] ?? DAY, shape, skew = 0 }) {
  const none = (unread) => ({ value: null, unread });
  if (store.refused || !name) return none(true);
  const file = path.join(store.dir, name);
  const read = readOwnFile(file, { cap: MARKER_CAP, uid: store.uid });
  if (!read) return none(!absent(file));
  const changed = Math.floor(read.stat.mtimeMs);
  if (!fresh(changed, now, window, skew)) return none(!(now - changed > window));
  try {
    const value = JSON.parse(read.text);
    if (!shape(value, store.maxChain)) return none(true);
    return fresh(value[field], now, window, skew) ? { value, unread: false } : none(!(now - value[field] > window));
  } catch {
    return none(true);
  }
}

// Whether no file is at `file`: false when the disk cannot say.
function absent(file) {
  try {
    lstatSync(file);
    return false;
  } catch (error) {
    return error?.code === 'ENOENT';
  }
}

// Writes `value` to the file `name` of the store, through a temporary file and a rename. Returns the file, or null when
// the store is refused. Creates the folder; throws only on a write the disk refuses.
function writeMarker(store, name, value) {
  return writeStoreFile(store, name, `${JSON.stringify(value)}\n`);
}

function writeStoreFile(store, name, content) {
  if (store.refused || !name) return null;
  mkdirSync(store.dir, { recursive: true, mode: 0o700 });
  const file = path.join(store.dir, name);
  const temporary = path.join(store.dir, `.${name}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
  writeFileSync(temporary, content, { flag: 'wx', mode: 0o600 });
  try {
    renameSync(temporary, file);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
  return file;
}

function remove(store, name) {
  if (store.refused || !name) return;
  rmSync(path.join(store.dir, name), { force: true });
}

// Arms `marker`, { route, session, brief, slug, chain, sha256 }, for its session, over any marker armed before.
// Returns the file, or null when the store is refused or the marker has a wrong shape.
export function arm(store, marker, { now = Date.now() } = {}) {
  const value = { route: marker.route, session: marker.session, brief: marker.brief, slug: marker.slug, chain: marker.chain, sha256: marker.sha256, publication: randomBytes(16).toString('hex'), armed_at: now };
  return isArmed(value, store.maxChain) ? writeMarker(store, sessionFile('armed', value.session), value) : null;
}

// Promotion copies the publication. Include the original fields so pre-upgrade markers also have a stable key.
function cancellation({ session, route, brief, slug, chain, sha256, armed_at, publication }) {
  const key = JSON.stringify([session, route, brief, slug, chain, sha256, armed_at, publication]);
  return `cancelled-${createHash('sha256').update(key).digest('hex')}.json`;
}

const active = (store, marker) => absent(path.join(store.dir, cancellation(marker)));

// The marker `session` armed, or null.
export function readArmed(store, session, { now = Date.now() } = {}) {
  const marker = readMarker(store, sessionFile('armed', session), { now, field: 'armed_at', shape: isArmed });
  return marker?.session === session && active(store, marker) ? marker : null;
}

// Revoke before waiting for cleanup. A timed-out lock or a promotion already copying the marker cannot
// undo cancellation. Only the exact publication observed before the wait may be removed afterwards.
export function cancelArmed(store, session, { route, now = Date.now() } = {}) {
  const marker = readArmed(store, session, { now });
  if (!marker || (route !== undefined && marker.route !== route)) return null;
  const receipt = cancellation(marker);
  writeMarker(store, receipt, { session });
  try {
    withLaunchLock(store, () => {
      const name = sessionFile('armed', session);
      const current = readMarker(store, name, { now, field: 'armed_at', shape: isArmed });
      if (current && cancellation(current) === receipt) remove(store, name);
    });
  } catch {
    // The receipt outlives both armed and ready markers. Sweep can remove the obsolete files later.
  }
  return marker;
}

// When `session` ends by a clear: its armed marker of route `clear` becomes its ready marker, with `ended_at` and
// `host_pid`, the host process the ending hook ran under. Any other armed marker of the session is deleted, as is a
// `clear` one with no host process to bind it to: the session is over. Returns the ready marker, or null.
export function promote(store, session, { hostPid, now = Date.now() } = {}) {
  // A plain clear creates no store. Recheck after waiting for the lock.
  if (!readArmed(store, session, { now })) return null;
  return withLaunchLock(store, () => {
    const marker = readArmed(store, session, { now });
    if (!marker || claimBusy(store, session)) return null;
    const ready = marker.route === 'clear' && isPid(hostPid) ? { ...marker, ended_at: now, host_pid: hostPid } : null;
    if (ready) writeMarker(store, sessionFile('ready', session), ready);
    remove(store, sessionFile('armed', session));
    return ready;
  });
}

// Claims the newest ready marker of the host process `hostPid` whose session ended at most READY_WINDOW ago, by
// renaming it, so of two callers one gets it and the other null. Returns the marker, or null.
export function takeReady(store, { hostPid, now } = {}) {
  if (store.refused || !isPid(hostPid)) return null;
  const read = (name) => {
    const marker = readMarker(store, name, { now: now ?? Date.now(), field: 'ended_at', window: READY_WINDOW, shape: isReady });
    return marker?.host_pid === hostPid && active(store, marker) ? marker : null;
  };
  const candidates = listStore(store)
    .filter((name) => /^ready-[\w-]{1,128}\.json$/u.test(name))
    .map((name) => [name, read(name)])
    .filter(([name, marker]) => marker && name === sessionFile('ready', marker.session))
    .sort(([, a], [, b]) => b.ended_at - a.ended_at);
  for (const [name, candidate] of candidates) {
    try {
      const marker = withLaunchLock(store, () => {
        const current = read(name);
        if (current?.session !== candidate.session || claimBusy(store, current.session)) return null;
        renameSync(path.join(store.dir, name), path.join(store.dir, sessionFile('taken', current.session)));
        return current;
      });
      if (marker) return marker;
    } catch {
      return null;
    }
  }
  return null;
}

const ARMED_FILE = new RegExp(String.raw`^armed-(${SESSION_PART})\.json$`, 'u');

// What the store holds for a session start after a clear, from one listing: { listed, armed }. `listed` is whether any
// armed or ready file is there at all; `armed`, whether some session has a well-formed `clear` marker armed, so its
// session end may still promote it.
export function clearPending(store, { now = Date.now() } = {}) {
  const names = store.refused ? [] : listStore(store);
  const listed = names.some((name) => /^(?:armed|ready)-/u.test(name));
  const armed = listed && names.some((name) => {
    const session = ARMED_FILE.exec(name)?.[1];
    return session !== undefined && readArmed(store, session, { now })?.route === 'clear';
  });
  return { listed, armed };
}

// Records the chain floor of `session`, { slug, chain, brief, route }, which `aidrian handoff check` holds it to, and
// the background route's `progress`, { tree, done, stalls }, when it is given; a progress of another shape writes nothing.
// `session` may be the short id a host printed for a session it started, which readFrom matches by prefix. `parent`, the
// session that handed off, is written only when it passes SESSION_ID and is not `session` in the case the disk folds to;
// isFrom does not read it, so a floor without one, or with a bad one, is the same floor (readHop).
export function noteFrom(store, session, { slug, chain, brief, route, progress, parent }, { now = Date.now() } = {}) {
  const named = typeof parent === 'string' && SESSION_ID.test(parent) && typeof session === 'string' && foldCase(parent) !== foldCase(session);
  const value = { slug, chain, brief, route, ...progress, ...(named ? { parent } : {}), at: now };
  return isFrom(value) && (noProgress(value) || isProgress(value)) ? writeMarker(store, sessionFile('from', session), value) : null;
}

// The chain floor `session` was given, or null: the highest of its own and every one filed under a short id it starts
// with, as a background start files one when the host had not listed the new session's full id yet. A lower floor under
// its own id never hides a higher one under a short id.
// `names` is a listing of the store storeNames gave, which the snapshot reads once for all its readers; a gate or a
// guard passes none, so it never counts a floor from an old listing.
export function readFrom(store, session, { now = Date.now(), names } = {}) {
  return highest(floorsOf(store, session, now, names))?.value ?? null;
}

const highest = (floors) => floors.reduce((high, each) => (high && high.value.chain >= each.value.chain ? high : each), null);

// The names in the store's folder, [] for a refused store or one that cannot be listed: what readFrom and readHop take
// as `names`.
export const storeNames = (store) => (store.refused ? [] : listStore(store));

// Of the floor readFrom picks for `session`: { parent, at, short, read }, where `parent` is the id it names when that
// passes SESSION_ID, else null; `at` its time; `short` the short id it is filed under, or null under the session's own
// id; and `read` the floor files it opened. Null with no floor, a refused store, or more than `limit` files to open.
export function readHop(store, session, { now = Date.now(), names, limit = Infinity } = {}) {
  if (store.refused) return null;
  const files = floorFiles(store, session, names);
  if (files.length > limit) return null;
  const pick = highest(files.map((name) => ({ name, value: readFloor(store, name, now) })).filter(({ value }) => value));
  if (!pick) return null;
  const { parent, at } = pick.value;
  const short = pick.name === sessionFile('from', session) ? null : SHORT_FROM.exec(pick.name)[1];
  return { parent: typeof parent === 'string' && SESSION_ID.test(parent) ? parent : null, at, short, read: files.length };
}

// Whether the background route started `session`, so no Human attends it: a chain floor of route `background` is filed
// for it, under its own id or a short one it starts with. lib/handoff-guard.mjs startedUnattended asks it.
export const startedInBackground = (store, session, { now = Date.now() } = {}) => floorsOf(store, session, now).some(({ value }) => value.route === 'background');

const readFloor = (store, name, now) => readMarker(store, name, { now, field: 'at', shape: isFrom });

// The names of the chain floors filed for `session`: its own, then those under a short id it starts with, from `names`
// when given, else from a listing of the store. Ids compare in the case the disk folds to: on such a disk, a floor under
// a short id in other letters is still the session's, and one that spells its full id in other letters is its own file.
function floorFiles(store, session, names) {
  if (typeof session !== 'string' || !SESSION_ID.test(session)) return [];
  const own = foldCase(session);
  const prefixOf = (name) => {
    const short = SHORT_FROM.exec(name)?.[1];
    return short !== undefined && foldCase(short) !== own && own.startsWith(foldCase(short));
  };
  return [sessionFile('from', session), ...(names ?? listStore(store)).filter(prefixOf)];
}

// Every chain floor filed for `session`, as { name, value }.
const floorsOf = (store, session, now, names) => floorFiles(store, session, names).map((name) => ({ name, value: readFloor(store, name, now) })).filter(({ value }) => value);

// Records that `session` started a background session from the brief whose bytes hash to `sha256`: { sha256, slug,
// brief, chain, id, session, name, cwd, mode }, where `id` is the id the gate names it by, `session` its full id or null,
// `name` a plain name or null, and `mode` the permission mode it started in, null when the host's default, or left out
// when the host does not say. `asked` is the host adapter's startChoice answer, kept as given, or left out; isStarted
// reads none of it, so no value of it voids the record that holds one start a session. A project run's start passes `sha256` and `brief` null and `project`, { run, issue,
// attempt }. Returns the file, or null when the store is refused or the value has a wrong shape.
export function noteStarted(store, session, started, { now = Date.now() } = {}) {
  const value = {
    sha256: started.sha256, slug: started.slug, brief: started.brief, chain: started.chain, ...(started.project === undefined ? {} : { project: started.project }),
    id: started.id, session: started.session ?? null, name: started.name ?? null, cwd: started.cwd, ...(started.mode === undefined ? {} : { mode: started.mode }),
    ...(started.asked === undefined ? {} : { asked: started.asked }), at: now,
  };
  return isStarted(value) ? writeMarker(store, sessionFile('started', session), value) : null;
}

// The background start `session` made in the last day, or null. `window` reads one made longer ago, while the sweep has
// not removed it, as a project run walks the chain of an issue's sessions.
export const readStarted = (store, session, ask) => lookStarted(store, session, ask).value;

// readStarted's answer as { value, unread }, where `unread` is true when a start record may be there that cannot be read
// (lookMarker), so `session` may have started one all the same.
export function lookStarted(store, session, { now = Date.now(), window } = {}) {
  return lookMarker(store, sessionFile('started', session), { now, field: 'at', shape: isStarted, ...(window ? { window } : {}) });
}

// A start record's file, `started-<the session that ran the gate>.json`, and the shortest id a host prints for a session
// it started before it lists the full one, as a chain floor is filed under one (SHORT_FROM).
const STARTED_FILE = new RegExp(String.raw`^started-(${SESSION_PART})\.json$`, 'u');
const SHORT_ID = 4;

// The folders of the background starts in the last day whose record names the new session `session`: by its full id,
// or, for a record that names none, by the id the host printed, which `session` starts with, in the case the disk folds
// to. Each start record's `cwd`, once; [] for a refused store or a session id of the wrong shape. The store is listed
// here, from its own listing, as a gate's floor reads are, and each file read checks the guards' deadline
// (deadline.mjs), so a store of many files cannot run a hook past its budget.
export function startedFolders(store, session, { now = Date.now() } = {}) {
  if (store.refused || typeof session !== 'string' || !SESSION_ID.test(session)) return [];
  const own = foldCase(session);
  const names = (record) => (record.session === null
    ? foldCase(record.id) === own || (record.id.length >= SHORT_ID && own.startsWith(foldCase(record.id)))
    : foldCase(record.session) === own);
  return [...new Set(startRecords(store, { now }).filter(names).map((record) => record.cwd))];
}

// Every background start of the last day the store holds. The store is read one entry at a time (storeEntries), and
// each entry checks the guards' deadline (deadline.mjs) before it is read, so a store of many files cannot run a hook
// past its budget, its listing included.
function startRecords(store, { now }) {
  const records = [];
  for (const name of storeEntries(store)) {
    const ran = STARTED_FILE.exec(name)?.[1];
    const record = ran ? readStarted(store, ran, { now }) : null;
    if (record) records.push(record);
  }
  return records;
}

// The background session that owns the work of a handoff chain now (docs/handoff.md#the-background-route): from the
// start record `session` made in the last day, each next record the session it started made in turn, as one that hands
// off again does, to the last, as { record, hops }, where `hops` counts the starts walked, 1 for `session`'s own. The
// walk ends at a record that names no full session id and at a session met twice, and never takes a project run's
// start, which is another piece of work than the brief's: the session that made it owns the brief still. Null when
// `session` made no start.
// `first`, when given, is the start record of `session` the caller already read: the walk starts from it rather than
// reading it again, so a caller that checked it walks from the very record it checked.
export function chainOwner(store, session, { now = Date.now(), first } = {}) {
  let record = first ?? readStarted(store, session, { now });
  if (!record) return null;
  const seen = new Set([foldCase(session)]);
  let hops = 1;
  while (!record.project && typeof record.session === 'string' && !seen.has(foldCase(record.session)) && hops < CHAIN_CEILING) {
    seen.add(foldCase(record.session));
    const next = readStarted(store, record.session, { now });
    if (!next || next.project) break;
    record = next;
    hops += 1;
  }
  return { record, hops };
}

// The owner of the work of the background session `id` the store holds a start record of from the last day: `id` is its
// full id, or the id the gate printed for it, of SHORT_ID characters or more, which its full id starts with, in the case
// the disk folds to. { record, hops } as chainOwner, `hops` counting the start of `id` too; { ambiguous: n } when n
// records name it; null when none does.
export function ownerOfStarted(store, id, { now = Date.now() } = {}) {
  if (store.refused || typeof id !== 'string' || id.length < SHORT_ID || !SESSION_ID.test(id)) return null;
  const given = foldCase(id);
  const names = (record) => [record.id, record.session].some((each) => typeof each === 'string' && foldCase(each).startsWith(given));
  const found = startRecords(store, { now }).filter(names);
  if (found.length > 1) return { ambiguous: found.length };
  if (!found.length) return null;
  const [first] = found;
  const later = !first.project && typeof first.session === 'string' ? chainOwner(store, first.session, { now }) : null;
  // A project run's start the session made is other work, as chainOwner never takes one.
  return later && !later.record.project ? { record: later.record, hops: later.hops + 1 } : { record: first, hops: 1 };
}

// A task worktree's record (noteWorktree): the file of `worktree` made in `session`, and its shape.
const WORKTREE_FILE = new RegExp(String.raw`^worktree-(${SESSION_PART})\.[0-9a-f]{12}\.json$`, 'u');
const worktreeFile = (session, worktree) => sessionFile('worktree', session)?.replace(/\.json$/u, `.${createHash('sha256').update(worktree).digest('hex').slice(0, 12)}.json`) ?? null;
const isWorktree = (value) => isObject(value) && typeof value.session === 'string' && SESSION_ID.test(value.session)
  && typeof value.worktree === 'string' && path.isAbsolute(value.worktree) && !hasControl(value.worktree) && Number.isFinite(value.at);

// Records that `aidrian worktree new` made the task worktree `worktree`, its real absolute path, in the session `session`:
// a file of its own, so two made at once both stand. Returns the file, or null when the store is refused or a value has
// a wrong shape.
export function noteWorktree(store, session, worktree, { now = Date.now() } = {}) {
  const value = { session, worktree, at: now };
  return isWorktree(value) ? writeMarker(store, worktreeFile(session, worktree), value) : null;
}

// The task worktrees made in `session` in the last 30 days (noteWorktree), each path once, in the case the disk folds
// the session id to; [] for a refused store or a session id of the wrong shape. Each file read checks the guards'
// deadline (deadline.mjs), as startedFolders does.
export function madeWorktrees(store, session, { now = Date.now() } = {}) {
  if (store.refused || typeof session !== 'string' || !SESSION_ID.test(session)) return [];
  const own = foldCase(session);
  const found = new Set();
  for (const name of listStore(store)) {
    const named = WORKTREE_FILE.exec(name)?.[1];
    if (named === undefined || foldCase(named) !== own) continue;
    checkDeadline();
    const record = readMarker(store, name, { now, field: 'at', shape: isWorktree });
    if (record && foldCase(record.session) === own && worktreeFile(record.session, record.worktree) === name) found.add(record.worktree);
  }
  return [...found];
}

// readStarted's record with the modification time of its file: { record, mtimeMs }, or null. A project run moves its
// driver's custody on a start record dated, by both, after the row that made that session the driver.
export function readStartedDated(store, session, { now = Date.now() } = {}) {
  const record = readStarted(store, session, { now });
  if (!record) return null;
  try {
    const stat = lstatSync(path.join(store.dir, sessionFile('started', session)));
    return stat.isFile() ? { record, mtimeMs: stat.mtimeMs } : null;
  } catch {
    return null;
  }
}

// How long a claim of a gate run that is starting a session holds: past the host's longest start and listing, so a run
// that died lets the next one start once it lapses.
export const CLAIM_AGE = 10 * 60 * 1000;
// How long a claim whose content cannot be read yet counts as one being written; older, it counts as kept.
const CLAIM_WRITE = 5 * 1000;

// One fixed lock for claim and clear transitions. Never run a host or ledger call under it.
export function withLaunchLock(store, change) {
  if (store.refused) return null;
  const anchor = path.join(store.dir, '.launch-claims');
  if (resolvedPath(store.dir) !== store.dir || looseFolder(store.dir, store.uid) || !absent(anchor)) return null;
  mkdirSync(store.dir, { recursive: true, mode: 0o700 });
  return withLocks([anchor], change, { waitMs: 500 });
}

// A gate can pause after cancelling the old marker. A clear published since then may already have
// reached its successor. A receipt holds as long as a background start record, not just the delivery window.
export function clearOwns(store, session, now) {
  for (const kind of ['armed', 'ready', 'taken']) {
    const armed = kind === 'armed';
    const { value, unread } = lookMarker(store, sessionFile(kind, session), {
      now, field: armed ? 'armed_at' : 'ended_at', shape: armed ? isArmed : isReady,
      window: kind === 'ready' ? READY_WINDOW : DAY,
    });
    if (unread || (value?.route === 'clear' && (kind === 'taken' || active(store, value)))) return true;
  }
  return false;
}

function mutateClaim(store, session, now, change) {
  const name = sessionFile('claim', session);
  if (store.refused || !name) return null;
  try {
    return withLaunchLock(store, () => {
      const at = now ?? Date.now(); // After waiting, so a lease cannot be promoted on a stale clock.
      if (!Number.isSafeInteger(at) || at < 0) return null;
      return change(name, at, claimState(store, path.join(store.dir, name), at));
    });
  } catch {
    return null;
  }
}

// Finish any exact deferred release first. Replace an expired pre-launch claim by rename, never unlinking it first.
export function claimStart(store, session, { now } = {}) {
  return mutateClaim(store, session, now, (name, at, current) => {
    if (current.busy && !consumeSettlement(store, session, current.claimId)) return { busy: current.busy };
    if (clearOwns(store, session, at)) return { busy: 'clear' };
    const claimId = randomBytes(16).toString('hex');
    writeMarker(store, name, { at, kept: false, claimId });
    return { claimed: true, claimId };
  }) ?? { busy: 'unknown' };
}

// Whether the claim of `session` holds now, without taking it: 'kept', 'running', or 'unknown', as claimStart's `busy`,
// or null when no claim holds. A gate asks it before work a refused start would leave behind, such as a worktree.
// `unread: true`, for a check before a stop, reads a claim whose content it cannot read or check as 'unknown' until
// CLAIM_AGE, as a start that may be under way, and as none after it, never as kept.
export function claimBusy(store, session, { now = Date.now(), unread = false } = {}) {
  const name = sessionFile('claim', session);
  if (store.refused || !name) return 'unknown';
  return claimState(store, path.join(store.dir, name), now, unread).busy;
}

// Whether the claim file `file` still holds: 'kept', 'running', 'unknown' for one that is no regular file of this user,
// or null when it lapsed. Content it cannot read or check counts as a run's claim being written for CLAIM_WRITE, and as
// a kept one after that, so a claim no read can check fails closed: a file of MARKER_CAP bytes or more, text
// that is no JSON, and a value that is not a plain object whose `kept` is a boolean, and whose `starting`, when there,
// is one too, such as `null` or a list.
function claimState(store, file, now, unread = false) {
  let stat;
  try {
    stat = lstatSync(file);
  } catch (error) {
    return { busy: error.code === 'ENOENT' ? null : 'unknown' };
  }
  if (!stat.isFile() || foreignFile(stat, store.uid)) return { busy: 'unknown' };
  // A preflight can race a replacement. Never pair the previous owner's mtime with the new owner's bytes.
  const found = readOwnFile(file, { uid: store.uid, cap: MARKER_CAP - 1 });
  const age = now - Math.floor((found?.stat ?? stat).mtimeMs);
  let value;
  try {
    value = found ? JSON.parse(found.text) : undefined;
  } catch {
    value = undefined;
  }
  if (!isClaim(value)) {
    if (unread) return { busy: age <= CLAIM_AGE ? 'unknown' : null };
    return { busy: age > CLAIM_WRITE ? 'kept' : 'running' };
  }
  if (!value.kept && age > CLAIM_AGE) return { busy: null };
  const running = !value.kept || (value.starting && age <= CLAIM_AGE);
  return { busy: running ? 'running' : 'kept', claimId: value.claimId };
}

// Legacy claims still block starts but no caller can prove ownership of one.
export const isStartClaimId = (id) => typeof id === 'string' && /^[a-f0-9]{32}$/u.test(id);
const isClaim = (value) => isObject(value) && Number.isSafeInteger(value.at) && value.at >= 0 &&
  (value.claimId === undefined || isStartClaimId(value.claimId)) &&
  typeof value.kept === 'boolean' && (value.starting === undefined || (value.kept && typeof value.starting === 'boolean'));

// Keeps the claim of `session` until settlement: after a start whose outcome is unknown, or a session that started and could not
// be held or stopped, so no later run of `session` starts another beside it. `starting` marks one kept as the start
// begins, which reads as a run's claim for CLAIM_AGE and as kept after it. Returns the file, or null.
export function keepClaim(store, session, { claimId, now, starting = false } = {}) {
  if (!isStartClaimId(claimId)) return null;
  return mutateClaim(store, session, now, (name, at, current) => current.claimId === claimId
    ? writeMarker(store, name, { at, claimId, kept: true, ...(starting ? { starting: true } : {}) })
    : null);
}

// True only when this owner removed its claim. A stale settlement cannot release another launch.
export function dropClaim(store, session, { claimId } = {}) {
  if (!isStartClaimId(claimId)) return false;
  return mutateClaim(store, session, undefined, (name, at, current) => {
    if (current.claimId !== claimId) return false;
    remove(store, name);
    return true;
  }) === true;
}

// A receipt is evidence of a conclusive result, not a second claim. Its name is unique to the acquisition:
// a delayed writer cannot overwrite a replacement's receipt. No host call or lock wait is needed to publish it.
const settlementFile = (claimId) => `claim-${claimId}.settled.json`;
const settlementBytes = (session, claimId, marker) => `${JSON.stringify({ session, claimId, started: marker?.id ?? null, child: marker?.session ?? null })}\n`;

// Only the common start gate knows which launches have conclusively finished. Keep the original result visible
// even if the disk refuses the receipt too. A replacement needs no cleanup from this writer.
export function settleClaim(store, session, claimId, marker) {
  if (dropClaim(store, session, { claimId })) return null;
  const name = sessionFile('claim', session);
  if (!store.refused && name && isStartClaimId(claimId)) {
    const current = claimState(store, path.join(store.dir, name), Date.now());
    if (!current.busy || (current.claimId && current.claimId !== claimId)) return null;
    try {
      if (writeStoreFile(store, settlementFile(claimId), settlementBytes(session, claimId, marker))) {
        return 'launch claim cleanup deferred; the next gate retries cleanup before deciding whether a new launch is allowed';
      }
    } catch {
      // Leave the claim in place and surface the storage failure below.
    }
  }
  return 'launch claim cleanup could not be recorded; check the continuation store and the recorded outcome before retrying';
}

function hasSettlement(store, session, claimId) {
  if (!isStartClaimId(claimId)) return false;
  const read = readOwnFile(path.join(store.dir, settlementFile(claimId)), { uid: store.uid, cap: MARKER_CAP });
  if (!read) return false;
  if (read.text === settlementBytes(session, claimId)) return true;
  // Publication is conclusive only while the matching record still protects the successor.
  const started = readStarted(store, session);
  return Boolean(started && read.text === settlementBytes(session, claimId, started));
}

// Called only under the launch lock, with the current claim read under that lock. Never remove the start record:
// the normal prior-session check must still refuse a duplicate after a successful launch.
function consumeSettlement(store, session, claimId) {
  if (!hasSettlement(store, session, claimId)) return false;
  remove(store, sessionFile('claim', session));
  remove(store, settlementFile(claimId));
  return true;
}

// Project preflight and clear publication can refuse before acquisition. Retry once, only for a matching receipt.
export function launchBusy(store, session) {
  const name = sessionFile('claim', session);
  if (store.refused || !name) return 'unknown';
  const current = claimState(store, path.join(store.dir, name), Date.now());
  if (!hasSettlement(store, session, current.claimId)) return current.busy;
  const released = mutateClaim(store, session, undefined, (file, at, owner) =>
    owner.claimId === current.claimId && consumeSettlement(store, session, owner.claimId));
  return released ? null : claimBusy(store, session);
}

const idOrNull = (value) => value === null || (typeof value === 'string' && SESSION_ID.test(value));
// A request names exactly one way to end: the host process of an attended session, with the shell that started it, or
// the id of a background session, with the shell whose terminal follows it or null. `last: true` marks the request of
// the last hop of a chain (noteLastEnding), which names its own id twice, no shell, no next session, and the random
// `token` the command printed, which no other request carries.
export const END_TOKEN = /^[0-9a-f]{32}$/u;
const isEnding = (value) => isObject(value) && typeof value.id === 'string' && SESSION_ID.test(value.id)
  && idOrNull(value.next) && Number.isFinite(value.at)
  && (value.last === undefined
    ? value.token === undefined
    : value.last === true && value.own === value.id && value.shell === null && value.next === null && typeof value.token === 'string' && END_TOKEN.test(value.token))
  && (isPid(value.host_pid)
    ? value.own === undefined && isPid(value.shell)
    : value.host_pid === undefined && typeof value.own === 'string' && SESSION_ID.test(value.own) && (value.shell === null || isPid(value.shell)));

// Records that `session` ends itself once its turn ends, and that the shell `shell` then opens the background session
// `id`, whose full id is `next` or null. An attended session names its host process `hostPid`, which the shell started;
// a background session names its own id `own`, as the host listed it, and `shell` null when no terminal follows it, so
// it only stops once `id` started. Returns the file, or null when the store is refused or a value has a wrong shape.
export function noteEnding(store, session, { hostPid, own, shell, id, next = null }, { now = Date.now() } = {}) {
  const value = { shell, id, next, ...(hostPid === undefined ? {} : { host_pid: hostPid }), ...(own === undefined ? {} : { own }), at: now };
  return isEnding(value) ? writeMarker(store, sessionFile('ending', session), value) : null;
}

// Records that `session`, the last hop of a chain, ends itself once its turn ends (`aidrian handoff end`), only when no
// request of its own is there. The file is made by a link, which fails when one is, so a gate's request noted before it
// always stands, and a gate's noted after it replaces it, since noteEnding renames over it. It never removes a request,
// even one that lapsed (OWN_ENDING_WINDOW): a successor's gate may be writing a fresh one at that moment, and the
// removal would erase it. A request there is left for the Stop hook, which takes whatever stands (takeEnding), and for
// the sweep. The request carries a random token, which the command prints, so the Stop hook can tell its own output
// from another program's line (lib/terminal-replace.mjs ranLastHop). Returns { token } when it noted one, also when its
// own request from a run before stands, with that request's token, 'held' when any other file is there, or null when
// the store is refused or the disk refuses the write.
export function noteLastEnding(store, session, { now = Date.now() } = {}) {
  const name = sessionFile('ending', session);
  const value = { shell: null, id: session, next: null, own: session, last: true, token: randomBytes(16).toString('hex'), at: now };
  if (store.refused || !name || !isEnding(value)) return null;
  const file = path.join(store.dir, name);
  const temporary = path.join(store.dir, `.${name}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    mkdirSync(store.dir, { recursive: true, mode: 0o700 });
    writeFileSync(temporary, `${JSON.stringify(value)}\n`, { flag: 'wx', mode: 0o600 });
    linkSync(temporary, file);
    return { token: value.token };
  } catch (error) {
    if (error.code !== 'EEXIST') return null;
  } finally {
    rmSync(temporary, { force: true });
  }
  // Read only: this command's own request, from a run before, stands as it is, with its token.
  const there = lookMarker(store, name, { now, field: 'at', window: OWN_ENDING_WINDOW, shape: isEnding }).value;
  return there?.last === true ? { token: there.token } : 'held';
}

// How far after the clock a request's file time or `at` may be and still count: the gate that wrote it may have read
// its clock a moment later than the reader, or on a clock a little ahead.
export const ENDING_SKEW = 5 * 1000;

// Takes the request of `session` to end itself and deletes it, so it acts once: { shell, id, next, at } with `hostPid` or
// `own`, and `last` and `token` for the last hop's (noteLastEnding), or null. One that names a host process holds ENDING_WINDOW, one
// that names the session's own id OWN_ENDING_WINDOW. `at` is when the gate noted it, so the Stop hook can tell a later
// turn's stop (lib/terminal-replace.mjs endAfterTurn). Never throws on a missing or refused store.
// It claims the file first, by a rename to a name of its own, and reads and deletes only what it claimed: a request a
// gate writes after the claim lands under the request's name, which the claim left empty, and stays for the next stop,
// and one written before it is the one claimed and acted on as the gate's. So no reader ever deletes a request it did
// not read. It reads the clock, `clock()`, only after the claim, so a request written the moment before it is never
// dated after that time, and it lets a time up to ENDING_SKEW after it count, for a clock a little ahead.
// It deletes a claimed file only when it acts on it, or when it lapsed. It puts back under the request's name, by a
// link that never replaces a request written there since, one `keep(request)` says is not its own to act on, and one
// that gives no request for any other reason, as a time further ahead than ENDING_SKEW, so a request it cannot read is
// never lost; then it calls `held()` and returns null. A claim that fails for any reason but a missing file calls
// `held()` too, since a request may stand there. `claimed` runs between the claim and the read, for a test to write there,
// and `link` is the link that puts a claim back, for a test to fail.
export function takeEnding(store, session, { clock = Date.now, keep = () => false, held = () => {}, claimed = () => {}, link = linkSync } = {}) {
  const name = sessionFile('ending', session);
  if (store.refused || !name) return null;
  const claim = `.${name}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    renameSync(path.join(store.dir, name), path.join(store.dir, claim));
  } catch (error) {
    // None there: nothing to act on. A claim the disk refuses may hide a request, which it cannot tell from none.
    if (error?.code !== 'ENOENT') held();
    return null;
  }
  claimed();
  const now = clock();
  const host = lookMarker(store, claim, { now, field: 'at', window: ENDING_WINDOW, shape: isEnding, skew: ENDING_SKEW });
  const own = host.value ? host : lookMarker(store, claim, { now, field: 'at', window: OWN_ENDING_WINDOW, shape: (each) => isEnding(each) && each.host_pid === undefined, skew: ENDING_SKEW });
  const value = own.value;
  const request = value && {
    shell: value.shell, id: value.id, next: value.next, ...(value.host_pid === undefined ? { own: value.own } : { hostPid: value.host_pid }),
    ...(value.last === true ? { last: true, token: value.token } : {}), at: value.at,
  };
  // A request that lapsed goes; one it acts on goes once it read it.
  const lapsed = !value && !(host.unread && own.unread);
  if (lapsed || (request && keep(request) !== true)) {
    try {
      remove(store, claim);
    } catch {
      // Left for the sweep, which removes a temporary file after a day.
    }
    return request;
  }
  putBack(store, claim, name, link);
  held();
  return null;
}

// Moves the claimed file `claim` back to the request's name `name`, by a link that fails when a request was written
// there since, which then stands, and removes the claim. A link that fails for any other reason, as a full disk, leaves
// the claim under its own name, the one copy of that request, for the sweep after a day. Never throws.
function putBack(store, claim, name, link) {
  try {
    link(path.join(store.dir, claim), path.join(store.dir, name));
  } catch (error) {
    // A newer request is there, and stands: the claim goes. Any other failure keeps the claim.
    if (error?.code !== 'EEXIST') return;
  }
  try {
    remove(store, claim);
  } catch {
    // Left for the sweep, which removes a temporary file after a day.
  }
}

// How long the last hop's stop counts as under way once its helper noted it (noteStopping): longer than the host's
// listing and stop command take, each held to its own timeout, so the session is gone before the note lapses.
export const STOPPING_WINDOW = 60 * 1000;
const isStopping = (value) => isObject(value) && Number.isFinite(value.at);

// Records that the helper of the last hop `session` is about to stop the session (lib/terminal-replace.mjs
// lastHopCheck), before that check reads the store for a successor or a start under way, so a gate of that session
// whose start would begin after the check reads it (stoppingNow) and starts nothing (lib/session-start-gate.mjs).
// Returns the file, or null when the store is refused or the disk refuses the write.
export function noteStopping(store, session, { now = Date.now() } = {}) {
  try {
    return writeMarker(store, sessionFile('stopping', session), { at: now });
  } catch {
    return null;
  }
}

// Removes the note of `session` (noteStopping), once its helper stops nothing after all. Never throws.
export function dropStopping(store, session) {
  try {
    remove(store, sessionFile('stopping', session));
  } catch {
    // It lapses with STOPPING_WINDOW.
  }
}

// Whether the helper of the last hop `session` noted within STOPPING_WINDOW that it stops the session (noteStopping),
// or a record there cannot be read, which may be one. Never throws: a store it cannot read counts as one.
export function stoppingNow(store, session, { now = Date.now() } = {}) {
  try {
    const look = lookMarker(store, sessionFile('stopping', session), { now, field: 'at', window: STOPPING_WINDOW, shape: isStopping, skew: ENDING_SKEW });
    return look.value !== null || look.unread;
  } catch {
    return true;
  }
}

const isFollow = (value) => isObject(value) && isPid(value.shell) && Number.isFinite(value.at);

// Records that the terminal of the shell `shell` follows the background session `session`, its full id or the short one
// the host printed. Returns the file, or null.
export function noteFollow(store, session, { shell }, { now = Date.now() } = {}) {
  const value = { shell, at: now };
  return isFollow(value) ? writeMarker(store, sessionFile('follow', session), value) : null;
}

// The shell whose terminal follows `session`, from the last FOLLOW_AGE, under its own id or a short one it starts with, the
// latest if several whose shell `live(shell)` accepts: { shell, id }, where `id` is the id it was filed under; or null.
export function readFollow(store, session, { now = Date.now(), live = () => true } = {}) {
  if (typeof session !== 'string' || !SESSION_ID.test(session)) return null;
  const read = (id) => {
    const value = readMarker(store, sessionFile('follow', id), { now, field: 'at', shape: isFollow });
    return value && { shell: value.shell, id, at: value.at };
  };
  const shorts = listStore(store).map((name) => SHORT_FOLLOW.exec(name)?.[1]).filter((short) => short !== undefined && short !== session && session.startsWith(short));
  const found = [read(session), ...shorts.map(read)].filter((each) => each && live(each.shell));
  if (found.length === 0) return null;
  const latest = found.reduce((last, each) => (each.at > last.at ? each : last));
  return { shell: latest.shell, id: latest.id };
}

// Keeps `bytes`, a brief that passed the check, as `continued-<sha256>.md` in the store, owner-only, so the session a
// background start begins reads the very bytes the gate checked. Returns its path, or null when the store is refused.
export function keepBrief(store, bytes, sha256) {
  return SHA256.test(sha256) ? writeStoreFile(store, `continued-${sha256}.md`, bytes) : null;
}

// Whether the kept copy at `file` still holds the bytes whose sha256 is `sha256`: { path, bytes } when it is a regular
// file, no symlink, owned by this process's user `uid`, under BRIEF_CAP, named `continued-<sha256>.md`, and its bytes hash
// to `sha256`, where `bytes` are the very bytes that were hashed, from one read; else { problem }. `aidrian handoff verify`
// runs it for the session a background start began and prints those bytes, which that session follows in place of the
// file, so a copy changed after the gate kept it, or after the check, is never followed.
export function verifyKept(file, sha256, { uid = processUid(), requirePrivate = false } = {}) {
  if (typeof sha256 !== 'string' || !SHA256.test(sha256)) return { problem: 'the sha256 is not 64 lowercase hexadecimal digits' };
  if (path.basename(String(file)) !== `continued-${sha256}.md`) return { problem: `is not named continued-${sha256}.md` };
  let fd;
  try {
    if (lstatSync(file).isSymbolicLink()) return { problem: 'is a symlink' };
    fd = openSync(file, NO_FOLLOW);
    const stat = fstatSync(fd);
    if (!stat.isFile()) return { problem: 'is not a regular file' };
    if (foreignFile(stat, uid)) return { problem: `is owned by another user (uid ${stat.uid})` };
    if (requirePrivate && (stat.mode & 0o077) !== 0) return { problem: 'allows group or other access' };
    if (stat.size >= BRIEF_CAP) return { problem: `is ${stat.size} bytes, larger than any brief the gate keeps` };
    const bytes = readFileSync(fd);
    const actual = createHash('sha256').update(bytes).digest('hex');
    return actual === sha256 ? { path: file, bytes } : { problem: `changed since the gate kept it: its bytes hash to ${actual}` };
  } catch (error) {
    return { problem: error.code === 'ENOENT' ? 'does not exist' : `cannot be read (${error.code ?? 'unreadable'})` };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

// The newest brief in the store's handoffs folder, by modification time, whichever session wrote it: { name, slug }, or
// null, and null when the store is refused. A brief counts when its name matches BRIEF_FILE with a slug SLUG matches and
// no control character, and lstat reports a regular file this user owns. It reads only the listing: no brief's text.
export function latestBrief(store) {
  if (store.refused) return null;
  let newest = null;
  for (const name of listFolder(store.handoffs)) {
    if (!BRIEF_FILE.test(name) || !SLUG.test(slugOf(name)) || hasControl(name)) continue;
    try {
      const stat = lstatSync(path.join(store.handoffs, name));
      if (stat.isFile() && !foreignFile(stat, store.uid) && !(newest?.mtimeMs >= stat.mtimeMs)) newest = { name, slug: slugOf(name), mtimeMs: stat.mtimeMs };
    } catch {
      // Gone meanwhile.
    }
  }
  return newest && { name: newest.name, slug: newest.slug };
}

const checkedFile = (name) => (BRIEF_FILE.test(name) && SLUG.test(slugOf(name)) ? `checked-${name}.json` : null);

// Stamps the brief at `briefPath` as passed, with the sha256 of the bytes that passed, when it is a brief right inside
// the store's handoffs folder. Returns the file, or null.
export function stampChecked(store, briefPath, sha256, { now = Date.now() } = {}) {
  const place = briefPlace(store.handoffs, briefPath);
  if (place.problem || !SHA256.test(sha256)) return null;
  return writeMarker(store, checkedFile(path.basename(place.path)), { sha256, at: now });
}

// The sha256 of the brief named `name` when it last passed the check, or null.
export function checkedSha(store, name, { now = Date.now() } = {}) {
  return readMarker(store, checkedFile(name), { now, field: 'at', shape: isChecked })?.sha256 ?? null;
}

// Deletes each file the store wrote that is past its kind's age, a leftover temporary file of its own included, and
// nothing else. Never throws.
export function sweep(store, now = Date.now()) {
  if (store.refused) return;
  const expiredClears = [];
  for (const name of listStore(store)) {
    const temporary = TEMPORARY.exec(name)?.[1];
    if (!STORE_FILE.test(temporary ?? name)) continue;
    const age = temporary ? DAY : AGES[KIND.exec(name)[1]];
    try {
      const file = path.join(store.dir, name);
      if (now - Math.floor(lstatSync(file).mtimeMs) <= age) continue;
      if (/^(?:armed|ready|taken)-[\w-]+\.json$/u.test(name)) expiredClears.push({ file, age });
      else unlinkSync(file);
    } catch {
      // Gone already, or another sweep got it.
    }
  }
  // One bounded wait for the whole batch. A gate may have replaced any candidate since the listing.
  if (!expiredClears.length) return;
  try {
    withLaunchLock(store, () => {
      for (const { file, age } of expiredClears) {
        try {
          if (now - Math.floor(lstatSync(file).mtimeMs) > age) unlinkSync(file);
        } catch {
          // A missing or unwritable marker does not prevent checking the rest.
        }
      }
    });
  } catch {
    // A busy store leaves the candidates for the next sweep.
  }
}

function listFolder(dir) {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

const listStore = (store) => listFolder(store.dir);

// The names in the store's folder, read one at a time, the guards' deadline checked before each: none when it cannot
// be opened.
function* storeEntries(store) {
  checkDeadline();
  let dir;
  try {
    dir = opendirSync(store.dir);
  } catch {
    return;
  }
  try {
    for (let entry = dir.readSync(); entry !== null; entry = dir.readSync()) {
      checkDeadline();
      yield entry.name;
    }
  } finally {
    dir.closeSync();
  }
}
