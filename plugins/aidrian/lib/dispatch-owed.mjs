// The `dispatch_owed` row: the one durable fact that a command named reviewer work a session has not dispatched yet.
// `aidrian pr review` appends it before it prints a `status: "dispatch"` result (lib/review/run.mjs runReview), and a
// later `dispatch` row of that same session's main thread closes it, so the Stop hook's review-loop check can read an
// obligation from an earlier turn, which the turn-local transcript read can never show it
// (docs/dispatch-log.md#dispatch_owed-when-a-reviews-dispatch-step-is-printed).
//
// What a row is, and what it is not. It exists only where the command computed a dispatch step from the review plan,
// the review record and the forge: no sentence, skill or agent mints one. It is evidence that a command named work,
// never proof that the work is owed or undone — the store is machine-local and any session that can write the state
// folder can write a row. Its one effect is one Stop send-back, which holds a session in its turn and asks it to
// recheck the head and dispatch nothing twice; it gates, blocks and grants nothing.
//
// Provenance, not syntax. `aidrian pr review` does not author the reviewer's prompt, so there is no brief and no
// `prompt_sha256` to match as the residual floor's join does (review/residual-filed.mjs judgeEvidence, copied here and
// not called). What joins the two rows is session identity, main-thread origin, non-resumption and the place of each
// row in the log. The dispatched agent's type is deliberately not matched: `agent_type` carries the host's own name for
// an agent, so matching it would either branch shared code on a host's naming or send sessions back where the names
// differ. A closing row therefore shows that the session kept dispatching from its main thread after the command named
// work, never that the named reviewers ran. Which passes ran is what the review record and `aidrian pr attest` hold.
//
// The other row this module reads, and why it is a reader of its own. `aidrian pr file-residuals <PR> --brief` appends
// a `judge_brief` row once it has reserved a head's one judge, before it prints the brief
// (docs/dispatch-log.md#judge_brief-when-a-residual-judges-brief-is-issued), and a session that never dispatches that
// judge holds its own record of the reservation with nothing reading it. `judgeBriefObligation` reads an open row of
// the stopping session as an obligation of the `judge` kind. It is a second reader beside the first, not one more arm
// of one filter, because almost nothing of the two rows is shared: the judge row carries no `repo`, `pr` or `head`
// field at all — the repository, pull request and head live inside `brief_mark`, which only `readJudgeMark` spells
// (lib/review/judge-mark.mjs) — its head may be 40 or 64 hex where an owed row's is 40, and what closes it is the
// judge's own dispatch, matched by that same mark, where an owed row is closed by any main-thread dispatch that
// follows it. Both walk the same window, newest first, with the same day, the same per-pull-request supersession and
// the same `seen` step-aside, and `logWindow` is the one bounded read they share, so reading both costs a stop one
// read of the log rather than two.
//
// The read is bounded and fails open. It falls on nearly every settled main-session stop, so it reads the tail of
// `dispatch-log.jsonl` alone rather than the whole log both parts of readLog parse (docs/working-agreement.md makes
// recurring cost a design constraint). The open keeps readRegularFile's discipline (lib/fs.mjs): one `openSync` with
// `O_RDONLY | O_NONBLOCK`, `fstatSync(fd).isFile()` on that same descriptor, and `readSync` from that descriptor's own
// size, so a named pipe at the log's path makes no stop wait on it. Whatever it cannot stand behind yields no
// obligation, and the answer says which read failed instead of passing an empty value off as "nothing owed".

import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';

import { obligationOf } from './continuation.mjs';
import { logPath } from './dispatch-log.mjs';
import { GIT_TIMEOUT_MS } from './git.mjs';
import { fresh } from './handoff-markers.mjs';
import { originRepo, repoName } from './remotes.mjs';
import { readJudgeMark } from './review/judge-mark.mjs';

// What every git read of this module runs under, since it runs inside the Stop hook, which the host stops waiting on:
// git's own limit, stated rather than inherited, and a signal that ends a git which ignores it. A read that times out
// answers nothing, so the rows it would have been compared against are dropped and no reminder is given.
const GIT_READ = Object.freeze({ timeout: GIT_TIMEOUT_MS, killSignal: 'SIGKILL' });

// How long an owed row may fire. It is the age of the continuation record that suppresses the second reminder
// (`review: DAY` in AGES, lib/handoff-markers.mjs): a row older than its suppression entry could fire again after the
// sweep removed that entry. test/dispatch-owed.test.mjs holds the two equal by reading both modules' source.
export const OWED_WINDOW_MS = 24 * 60 * 60 * 1000;

// How much of the log's end the reader parses. An owed row of the last day, and the rows after it, are far inside it;
// one pushed out of it, or into the rotated part, yields no obligation, which is a missed reminder and never a false one.
export const TAIL_BYTES = 512 * 1024;

// The row `aidrian pr review` appends before it prints a dispatch step. `main_thread` is whether the session's own main
// thread ran the command, from whether the host answered an agent name (lib/hosts/index.mjs sessionIdentity): presence
// only, never the host's name for the agent, so no shared code branches on a host's agent naming. A subagent's shell
// shares the root session id, so without it a step a subagent computed would reach the root session's Stop check as the
// root's own obligation.
//
// What that field rests on, where a host answers no agent name at all, as Codex's adapter and a test's own host do:
// there every row is minted `main_thread: true`, and what then keeps a subagent's step away from the root session is
// that the subagent's shell carries a session id of its own. A host whose subagent shells inherit the root's session id
// and answer no agent name has no protection left here, and needs its adapter to answer one (`agentName`) before this
// row can be trusted on it — not a weaker filter here.
//
// `repo` keeps a reminder of another repository's pull request out of a checkout that shares this machine-local store,
// and never leaves the reader. It is matched as `owner/name` alone, never by forge host, which is the identity a hook
// reads without loading a forge: two repositories of that name on different hosts are one repository to this filter.
export const owedRow = ({ ts, session, mainThread, repo, pr, head }) =>
  ({ event: 'dispatch_owed', ts, session_id: session, main_thread: mainThread, repo, pr, head });

// The same test appendEvent writes by, so a switch that stopped the writers stops every reader with them. One
// definition for the window read and both readers: each reader asks it itself, before anything else, so a caller that
// hands it a window it read earlier gets exactly the answer a reader that read the window itself would give.
const logging = (config) => Boolean(config?.telemetry?.enabled);

// The rows of the log's bounded tail, as `{ rows, unread }`: the rows in log order, or null with the read that failed
// ('telemetry', 'not-a-file', 'unparsable', 'threw'), or null for both where there is no log at all, a missing log
// being no failed read. It is exported so one stop can read the window once and hand it to both readers below: each of
// them falls on nearly every settled main-session stop, and a second 512 KiB read would buy nothing.
// A window it read also holds `starts`, the byte offset in the log where each row begins, `at`, the time just before the
// read opened the log, and `end`, the cursor of the read, `{ file, offset }`: the log file it read, by identity, and the
// offset where the read stopped, which the merge hand-back watermark is (handBackActions). Like every read here it is of
// the active log alone and of its last TAIL_BYTES, so a row rotated out, or pushed out of the tail, before a stop read it
// is never judged, and in a log over TAIL_BYTES a row that begins exactly at the tail's first byte is dropped as if cut
// (parseWindow).
export function logWindow(project, config, { tail = TAIL_BYTES } = {}) {
  try {
    if (!logging(config)) return { rows: null, unread: 'telemetry' };
    const window = tailOf(logPath(project, config, () => GIT_READ), tail);
    if (window === null) return { rows: null, unread: null };
    const parsed = parseWindow(window);
    return parsed === null ? { rows: null, unread: 'unparsable' }
      : { rows: parsed.rows, unread: null, starts: parsed.starts, at: window.at, end: { file: window.file, offset: window.from + window.bytes.length } };
  } catch (error) {
    return { rows: null, unread: error?.code === 'ENOTREG' ? 'not-a-file' : 'threw' };
  }
}

// Whether a `dispatch` row of `session` closes an owed row that sits before it in the log: the judge join minus the
// brief this command never authors. `main_thread !== false` and `resumed !== true` rather than `=== true` / `=== false`,
// because a row written before those fields existed carries neither, and reading a missing field as "not the main
// thread" would send sessions back for dispatches they made.
const closes = (row, session) => row?.event === 'dispatch' && row.session_id === session
  && row.main_thread !== false && row.resumed !== true;

// The obligation an open `dispatch_owed` row of `session` names, as `{ obligation, unread }`: the obligation or null,
// and which read failed ('telemetry', 'not-a-file', 'unparsable', 'threw') or null when none did. The caller may use a
// fallback knowing the read failed; the Stop hook reads `obligation` and ignores `unread` knowingly, because the only
// channel it has is the log this read could not read (docs/working-agreement.md).
//
// At most one obligation an answer: the newest row still owed, walking back from the end of the window. `seen` says the
// session was already told of an obligation, so the answer is the newest one it has **not** heard, never the newest row
// outright: with rows open for two pull requests, an answer that stopped at the newest would name the obligation the
// record already holds at every later stop, and the older one would stay hidden until the newer left the window, while
// docs/dispatch-log.md promises it is deferred to a later stop. A pull request a later row of the window already named
// supersedes its earlier rows, told or not, so an older head of that pull request is never named behind its newer one.
//
// A row yields none when telemetry is off, when the log is no regular file, when a
// line of the window does not parse, when it is older than OWED_WINDOW_MS, when it is another session's, when its own
// `main_thread` is false, when its `repo` is not this project's, when it fell outside the tail window, or when a
// `dispatch` row after it closes it. `repo` is a thunk, asked at most once and only when a row needs it, so a stop with
// nothing owed costs no git call; it answers null where git cannot say, or did not answer in time, and every row is
// then dropped. Both its read and the state folder's run under GIT_READ, this hook's own bound. `seen` is asked only
// about a row that is otherwise owed, so a caller whose record lives behind a git read pays for it no sooner.
export function owedObligation(project, config, session, { now = Date.now(), tail = TAIL_BYTES, seen = () => false,
  window, repo = () => originRepo(project, GIT_READ) } = {}) {
  try {
    if (!logging(config)) return { obligation: null, unread: 'telemetry' };
    if (typeof session !== 'string' || session === '') return { obligation: null, unread: null };
    // The window a caller already read, where it read one, and otherwise this reader's own read of it. The session
    // guard comes first either way, so a stop this row could never name still costs no read at all.
    const { rows, unread } = window ?? logWindow(project, config, { tail });
    if (rows === null) return { obligation: null, unread };
    let named;
    const here = () => (named === undefined ? (named = repoName(repo()) ?? null) : named);
    // The pull requests a later row of the window already named: an earlier row of one is that row's own earlier head
    // or stage, which the later row superseded, so it is never named behind it.
    const superseded = new Set();
    for (let at = rows.length - 1; at >= 0; at -= 1) {
      const row = rows[at];
      if (row.event !== 'dispatch_owed' || row.session_id !== session || row.main_thread === false) continue;
      const obligation = obligationOf({ kind: 'dispatch', pr: row.pr, head: row.head });
      if (!obligation || !fresh(Date.parse(row.ts), now, OWED_WINDOW_MS)) continue;
      if (typeof row.repo !== 'string' || here() === null || repoName(row.repo) !== here()) continue;
      if (superseded.has(obligation.pr)) continue;
      superseded.add(obligation.pr);
      if (rows.slice(at + 1).some((later) => closes(later, session))) continue;
      // Already told: this stop names the next obligation still owed instead, which is what defers an older one to a
      // later stop rather than hiding it behind the newest row for as long as that row is in the window.
      if (seen(obligation)) continue;
      return { obligation, unread: null };
    }
    return { obligation: null, unread: null };
  } catch (error) {
    return { obligation: null, unread: error?.code === 'ENOTREG' ? 'not-a-file' : 'threw' };
  }
}

// Whether a `dispatch` row of `session` closes the `judge_brief` row whose mark is `mark`: the judge's own dispatch,
// matched by the brief's mark alone and never by any other dispatch of the session, which is the opposite of the owed
// row's join above and is why there are two.
//
// No `main_thread` or `resumed` test joins this one, on purpose, and against the stricter join the residual floor
// proves its judge by (review/residual-filed.mjs judgeEvidence, which keeps demanding `main_thread: true` and
// `resumed: false`). A dispatch carrying that mark spends the head's one judge whichever thread made it, so a stricter
// join here would hold the obligation open and ask a session for a dispatch it can never make a second time. This join
// is a hook's silence, not a merge proof, and the floor's own proof is untouched.
//
// A `dispatch` row written before `brief_mark` existed carries none and closes nothing: the cost is one send-back
// asking for a recheck, the conservative direction, which docs/dispatch-log.md states as a residual.
const closesBrief = (row, session, mark) => row?.event === 'dispatch' && row.session_id === session
  && row.brief_mark === mark;

// A `judge_brief` row of `session` that may still name an obligation: its own row, stamped as the main thread's.
//
// `main_thread === true`, not `!== false`, so a row carrying no such field names nothing **for the reminder**. A row
// older than the field was written by a command with no agent test at all, so a subagent that reached it there minted
// a row indistinguishable from the root's — and a subagent's shell shares the root session's id, so inside the one-day
// window after an upgrade such a row would reach the root session's stop as the root's own, asking it to dispatch a
// judge with a printed prompt its conversation may never have held. Reading the field strictly costs a legacy
// main-thread row its reminder for that same day, which is the direction every rule here takes: a missed reminder over
// a false one (docs/dispatch-log.md).
//
// It costs the verdict nothing. The residual floor's own join (review/residual-filed.mjs judgeEvidence) reads this
// field not at all — it proves the judge from `event`, `brief_mark` and `prompt_sha256`, and from the `main_thread` of
// the `dispatch` row that follows — so a legacy row still proves a judge exactly as before, and only this hook's
// silence changed (test/residual-filed-evidence.test.mjs holds that half).
const judgeRowOf = (row, session) => row?.event === 'judge_brief' && row.session_id === session
  && row.main_thread === true;

// The obligation an open `judge_brief` row of `session` names, as `{ obligation, unread }`, by exactly the rules
// `owedObligation` answers by: at most one obligation an answer, the newest row still owed that the session has not
// been told of, every row of another session, another repository or a day ago dropped, every failed read named rather
// than passed off as "nothing owed", and nothing but `{ kind, pr, head }` in the answer — no repository, no mark, no
// text, so nothing a row carries reaches the model as words.
//
// What is this reader's own. The row holds no `repo`, `pr` or `head` field, so all three come out of `brief_mark`
// through `readJudgeMark`, which has already bounded the pull request to a safe integer with no leading zero and the
// head to 40 or 64 lower-case hex before any of it is interpolated anywhere. A mark it refuses yields nothing. The
// repository is then matched as the owed reader matches `row.repo`, by `owner/name` against the checkout's own origin,
// with every row dropped where git cannot say. The brief's kind, residual or security, is read from the mark and
// deliberately left out of the obligation, so the continuation store's three-field shape is unchanged.
//
// What it does not prove, and cannot. The row is a reservation of the head's one judge, never that a brief was printed
// and never that a dispatch is owed: the command marks the reservation `printed` right after the row, so
// printed-and-undispatched is the modal state, and it cannot be told from unprinted here. Telling them apart would
// mean reading the review record, whose module takes locks and snapshots and runs under `withGitFacts`, on exactly the
// Stop path this module is a leaf of — and `printed` alone would not stop the one recovery that voids the head, a
// prompt reconstructed rather than kept. So the case is stated for whatever reads this answer, not read here
// (docs/dispatch-log.md).
//
// What supersedes what. A later row of the window supersedes an earlier one by the brief's kind **and** its pull
// request, never by the pull request alone: one head can hold a residual-judge and a security-judge reservation at the
// same time, each its own mark, its own row and its own dispatch, because the record keys a reservation by kind
// (review/residual-filed.mjs briefTaken). Keyed on the pull request alone, a closed row of one kind would supersede the
// other kind's still-open row of that same head, answering nothing and leaving a reservation that has already spent
// that kind's one judge with no reminder at all — the very stall this reader exists to end.
//
// Inside one kind the pull request is the key, so a brief reserved again at a newer head supersedes the earlier
// reservation and the earlier head is never named behind the newer. That is also why the set is added to **above** the
// closure test: a newer head closed by its own dispatch must still keep that kind's stale earlier head from firing.
export function judgeBriefObligation(project, config, session, { now = Date.now(), tail = TAIL_BYTES,
  seen = () => false, window, repo = () => originRepo(project, GIT_READ) } = {}) {
  try {
    if (!logging(config)) return { obligation: null, unread: 'telemetry' };
    if (typeof session !== 'string' || session === '') return { obligation: null, unread: null };
    const { rows, unread } = window ?? logWindow(project, config, { tail });
    if (rows === null) return { obligation: null, unread };
    let named;
    const here = () => (named === undefined ? (named = repoName(repo()) ?? null) : named);
    // What a later row already named, by kind and pull request both, as the block above this function explains.
    const superseded = new Set();
    for (let at = rows.length - 1; at >= 0; at -= 1) {
      const row = rows[at];
      if (!judgeRowOf(row, session)) continue;
      const mark = readJudgeMark(row.brief_mark);
      if (mark === null) continue;
      const obligation = obligationOf({ kind: 'judge', pr: mark.pr, head: mark.head });
      if (!obligation || !fresh(Date.parse(row.ts), now, OWED_WINDOW_MS)) continue;
      if (here() === null || repoName(mark.repo) !== here()) continue;
      // The kind stays inside the walk: the answer keeps its three fields, so no brief kind reaches the caller.
      const reserved = `${mark.kind.kind} ${obligation.pr}`;
      if (superseded.has(reserved)) continue;
      superseded.add(reserved);
      if (rows.slice(at + 1).some((later) => closesBrief(later, session, row.brief_mark))) continue;
      if (seen(obligation)) continue;
      return { obligation, unread: null };
    }
    return { obligation: null, unread: null };
  } catch (error) {
    return { obligation: null, unread: error?.code === 'ENOTREG' ? 'not-a-file' : 'threw' };
  }
}

// The two rows of the draft half of the review-loop check, for a host that reads no transcript
// (docs/dispatch-log.md#draft_opened-and-draft_settled-when-a-shell-call-opens-or-settles-a-draft). The Bash rule that
// sees a draft `gh pr create` appends `draft_opened`, with the pull request its output links, or `pr: null` where the
// output links none, which is a failed read and never "no draft". `draft_settled` is a review result an `aidrian pr
// review` or `aidrian pr await-review` printed, with the repository and pull request the result itself names. Neither a
// merge nor a dispatch closes a draft: what a draft owes is a review of that pull request (issue #1426's ruling).
// `main_thread` is whether the host named no agent for the call, as owedRow's is.
export const draftOpenedRow = ({ ts, session, mainThread, repo, pr }) =>
  ({ event: 'draft_opened', ts, session_id: session, main_thread: mainThread, repo, pr });
export const draftSettledRow = ({ ts, session, mainThread, repo, pr }) =>
  ({ event: 'draft_settled', ts, session_id: session, main_thread: mainThread, repo, pr });

// The row of the merge hand-back check on a host that reads no transcript
// (docs/dispatch-log.md#call_actions-what-a-shell-call-did-for-the-merge-hand-back-check): the gate verdicts, filings,
// pushes and merges one shell call yielded (lib/transcript-actions.mjs shellActions), in the order the transcript fold
// would give them. It carries no repository, as the transcript path filters gates by none, so writing it asks no git.
export const callActionsRow = ({ ts, session, mainThread, actions }) =>
  ({ event: 'call_actions', ts, session_id: session, main_thread: mainThread, actions });

const mainRowOf = (row, event, session) => row?.event === event && row.session_id === session && row.main_thread === true;
// A printed review of the draft's own repository, as `owner/name`, and pull request.
const settles = (row, session, repo, pr) => mainRowOf(row, 'draft_settled', session)
  && typeof row.repo === 'string' && repoName(row.repo) === repo && row.pr === pr;

// The draft an open `draft_opened` row of `session` names, as `{ obligation, unread }`, by the rules owedObligation
// answers by: the newest row still owed that the session has not been told of, as `{ kind: 'draft', pr, head: null }`;
// none for a row of another session, of a subagent, of another repository, a day old, outside the bounded tail, or
// with a `draft_settled` row of its repository and pull request after it; and every failed read named, never passed
// off as "nothing owed". Its own failed read is 'unnumbered': a draft create whose output linked no pull request, which
// no settlement clears, answered only where no numbered draft is owed.
export function draftObligation(project, config, session, { now = Date.now(), tail = TAIL_BYTES, seen = () => false,
  window, repo = () => originRepo(project, GIT_READ) } = {}) {
  try {
    if (!logging(config)) return { obligation: null, unread: 'telemetry' };
    if (typeof session !== 'string' || session === '') return { obligation: null, unread: null };
    const { rows, unread } = window ?? logWindow(project, config, { tail });
    if (rows === null) return { obligation: null, unread };
    let named;
    const here = () => (named === undefined ? (named = repoName(repo()) ?? null) : named);
    const superseded = new Set();
    let unnumbered = false;
    // Every draft still open, newest first. `seen` is asked with this list too, so a caller can count only the drafts
    // its note holds that are still open against its cap, and settled ones never use it up.
    const open = [];
    for (let at = rows.length - 1; at >= 0; at -= 1) {
      const row = rows[at];
      if (!mainRowOf(row, 'draft_opened', session) || !fresh(Date.parse(row.ts), now, OWED_WINDOW_MS)) continue;
      if (typeof row.repo !== 'string' || here() === null || repoName(row.repo) !== here()) continue;
      const later = rows.slice(at + 1);
      // An opening of no known number stays a failed read: no settlement can name it, so none clears it.
      if (row.pr === null) {
        unnumbered = true;
        continue;
      }
      const obligation = obligationOf({ kind: 'draft', pr: row.pr, head: null });
      if (!obligation || superseded.has(obligation.pr)) continue;
      superseded.add(obligation.pr);
      if (!later.some((each) => settles(each, session, here(), obligation.pr))) open.push(obligation);
    }
    const obligation = open.find((each) => !seen(each, open)) ?? null;
    return { obligation, unread: obligation === null && unnumbered ? 'unnumbered' : null };
  } catch (error) {
    return { obligation: null, unread: error?.code === 'ENOTREG' ? 'not-a-file' : 'threw' };
  }
}

// The shape of each action a `call_actions` row may hold, as callActions builds it. A route's fields become a command
// the send-back recommends (stop-handback.mjs routeReason), and anything on the machine can write the log, so each is
// held to the grammar pr-auto-merge-verdicts.mjs filingRoute gives it, and a path or repository to a string.
const FILINGS = new Set(['file-residuals', 'file-findings']);
const OWNER_NAME = /^[\w.-]+\/[\w.-]+$/u;
const ownerOrNull = (value) => value === null || (typeof value === 'string' && OWNER_NAME.test(value));
const pullOrNull = (value) => value === null || (Number.isSafeInteger(value) && value > 0);
const only = (value, keys) => Object.keys(value).every((key) => keys.includes(key));
const isRoute = (route) => typeof route === 'object' && route !== null && only(route, ['kind', 'security', 'repo', 'named', 'head'])
  && FILINGS.has(route.kind) && typeof route.security === 'boolean' && ownerOrNull(route.repo) && ownerOrNull(route.named)
  && (route.head === null || (typeof route.head === 'string' && /^[0-9a-f]{40}$/u.test(route.head)));
const ACTION_SHAPES = {
  gate: (action) => only(action, ['kind', 'pr', 'path', 'plain', 'route']) && Number.isSafeInteger(action.pr) && action.pr > 0
    && (action.path === null || typeof action.path === 'string') && (action.plain === undefined || action.plain === true)
    && (action.route === undefined || isRoute(action.route)),
  // A filing's `repo` is absent where its `--repo` could not be read, which the transcript fold holds as undefined.
  filing: (action) => only(action, ['kind', 'filing', 'pr', 'security', 'repo']) && FILINGS.has(action.filing)
    && pullOrNull(action.pr) && typeof action.security === 'boolean' && (action.repo === undefined || ownerOrNull(action.repo)),
  push: (action) => only(action, ['kind']),
  merge: (action) => only(action, ['kind', 'pr']) && pullOrNull(action.pr),
};
const isAction = (action) => typeof action === 'object' && action !== null && !Array.isArray(action)
  && Object.hasOwn(ACTION_SHAPES, action.kind) && ACTION_SHAPES[action.kind](action);

// The merge hand-back actions of `session`'s main thread that no settled stop has judged yet, as `{ actions, unread }`,
// for a host that reads no transcript (scripts/hook-stop.mjs handBackStep): the `actions` of each `call_actions` row of
// the window in log order, of the session's main thread, fresh (OWED_WINDOW_MS), past `after`, the cursor the
// session's last judging stop wrote (lib/continuation.mjs handBackAfter), and whose every action has its shape. A row
// with one malformed action is dropped whole. Every failed read gives no actions, and `unread` names it.
// `cursor` is what a judging stop writes as the watermark: the window's `end`, the log file it read and the byte offset
// where that read stopped, or `after` when no window was read. A row is past the cursor when it begins at or after that
// offset of that same file, so the cursor follows the order rows were appended in and never their stamps: a writer
// stamps a row before it appends it (scripts/hook-bash-post.mjs), so a row appended after the stop's read can hold a time
// before, or equal to, a row the read held, and is judged at the next stop all the same, while it is still in the active
// log and in its last TAIL_BYTES, past its first row when the read starts after byte zero, and above the cursor of a log
// truncated in place that regrew past it before this read: a row no stop read before the log rotated is in the rotated part,
// and one pushed out of the tail is past the read, and neither is ever judged. A cursor of another file, the log having rotated or been
// replaced since, holds nothing of this log, so every row of the window is past it. A cursor past the end of this read,
// in the same file, is taken as a later stop's of the same session when `written`, the time its note was written, is
// at or after `at`, the time this read began, which a stop's clock taken late can also meet: this read judges nothing and keeps it, so an overlapping older stop does not move the
// watermark back when the newer one is written before it reads the note (the stop's own write can still overwrite one
// written after that read: scripts/hook-stop.mjs handBackStep). Both are this read's own, never the file as it is now,
// so a rotation after both reads, or a truncated file that grew back after this short read, decides nothing and stays a
// reset, while one that grew back to the cursor's offset before this read ends past it and is read as untouched; a rotation or truncation between
// the two reads can still let this stop overwrite a newer watermark. A cursor past this read's end
// written before the read began, or of no known time, is a file truncated since: every row of the window is past it.
// SHORTCUT: a file is told by its device, inode and birth time; a file that reuses the inode of the
// one the cursor names, on a filesystem that records no birth time, needs the log to rotate twice between two stops.
export function handBackActions(project, config, session, { now = Date.now(), tail = TAIL_BYTES, window, after = null, written = null } = {}) {
  try {
    if (!logging(config)) return { actions: [], unread: 'telemetry', cursor: after };
    if (typeof session !== 'string' || session === '') return { actions: [], unread: null, cursor: after };
    const { rows, unread, starts, end, at } = window ?? logWindow(project, config, { tail });
    if (rows === null) return { actions: [], unread, cursor: after };
    const same = after !== null && after.file === end.file;
    // Written after this read began, by a later stop of the session that read further into this same file: this read is
    // older than the watermark, so it judges nothing and keeps the watermark, rather than reading it as a reset.
    // Accepted residuals: a newer watermark of another file, rotated or truncated between the two reads, is read as a
    // reset, and a pre-truncation note whose stop took its clock late, or in this read's millisecond, is read as newer.
    if (same && after.offset > end.offset && Number.isFinite(written) && Number.isFinite(at) && written >= at) {
      return { actions: [], unread: null, cursor: after };
    }
    // Accepted residual: a log truncated in place that regrew to the watermark's offset before this read reuses it, so
    // the fresh rows below it are skipped.
    const from = same && after.offset <= end.offset ? after.offset : 0;
    const actions = [];
    rows.forEach((row, at) => {
      if (starts[at] < from || !mainRowOf(row, 'call_actions', session) || !fresh(Date.parse(row.ts), now, OWED_WINDOW_MS)) return;
      if (!Array.isArray(row.actions) || row.actions.length === 0 || !row.actions.every(isAction)) return;
      for (const action of row.actions) actions.push(action);
    });
    return { actions, unread: null, cursor: end };
  } catch (error) {
    return { actions: [], unread: error?.code === 'ENOTREG' ? 'not-a-file' : 'threw', cursor: after };
  }
}

// The last `tail` bytes of `file`, as { bytes, partial, from, file, at }, or null when there is no such file: `at` is the
// time just before the read opened the file, and `from` is the
// offset in the file where `bytes` begin, and `file` the file's identity, its device, inode and birth time, read from
// the same descriptor as a bigint stat, so a whole 64-bit inode is kept (lib/dispatch-log.mjs partId). One open,
// non-blocking, read as a regular file only on the descriptor the read itself uses (lib/fs.mjs readRegularFile): a
// named pipe, or any other entry that is no regular file, throws ENOTREG at once rather than making the read wait.
function tailOf(file, tail) {
  // Taken before the open, so a note written after this read began holds a time at or after it; a note's time is its stop's
  // clock, taken after that stop's own read, so a note of an earlier read can hold one too (handBackActions).
  const at = Date.now();
  let fd;
  try {
    fd = openSync(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  try {
    const stat = fstatSync(fd, { bigint: true });
    if (!stat.isFile()) throw Object.assign(new Error(`${file}: not a regular file`), { code: 'ENOTREG' });
    const size = Number(stat.size);
    const from = size > tail ? size - tail : 0;
    const length = size - from;
    const buffer = Buffer.alloc(length);
    let read = 0;
    while (read < length) {
      const got = readSync(fd, buffer, read, length - read, from + read);
      if (got === 0) break;
      read += got;
    }
    return { bytes: buffer.subarray(0, read), partial: from > 0, from, file: [stat.dev, stat.ino, stat.birthtimeNs].join(':'), at };
  } finally {
    closeSync(fd);
  }
}

// The rows of the window, in log order, as { rows, starts }, where `starts` holds the offset in the log at which each
// row begins, or null when a line of it does not hold a JSON object: a torn or partly unreadable window proves nothing
// about what is owed, the direction review/residual-filed.mjs takes for the whole log. A window that starts past the log's
// first byte drops its first line, even a whole row that begins exactly there, and one that holds no whole line at all reads as unparsable. Lines are cut on the bytes, so an
// offset counts bytes and never characters.
function parseWindow({ bytes, partial, from }) {
  const NEWLINE = 0x0a;
  const rows = [];
  const starts = [];
  let next = 0;
  if (partial) {
    // Accepted residual: a tail that begins exactly at a row's first byte drops that whole row too.
    const cut = bytes.indexOf(NEWLINE);
    next = cut === -1 ? bytes.length : cut + 1;
  }
  while (next < bytes.length) {
    const start = next;
    const cut = bytes.indexOf(NEWLINE, start);
    next = cut === -1 ? bytes.length : cut + 1;
    const line = bytes.toString('utf8', start, cut === -1 ? bytes.length : cut);
    if (line.trim() === '') continue;
    let value;
    try {
      value = JSON.parse(line);
    } catch {
      return null;
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
    rows.push(value);
    starts.push(from + start);
  }
  // A window that holds no whole line at all, because the bound fell inside one long row: no first whole line was
  // found, so the window says nothing about what is owed.
  return partial && rows.length === 0 ? null : { rows, starts };
}
