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
  repo = () => originRepo(project, GIT_READ) } = {}) {
  try {
    // The same test appendEvent writes by, so a switch that stopped the writers stops the reader with them.
    if (!config?.telemetry?.enabled) return { obligation: null, unread: 'telemetry' };
    if (typeof session !== 'string' || session === '') return { obligation: null, unread: null };
    const window = tailOf(logPath(project, config, () => GIT_READ), tail);
    if (window === null) return { obligation: null, unread: null };
    const rows = parseWindow(window);
    if (rows === null) return { obligation: null, unread: 'unparsable' };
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

// The last `tail` bytes of `file`, as { text, partial }, or null when there is no such file. One open, non-blocking,
// read as a regular file only on the descriptor the read itself uses (lib/fs.mjs readRegularFile): a named pipe, or any
// other entry that is no regular file, throws ENOTREG at once rather than making the read wait.
function tailOf(file, tail) {
  let fd;
  try {
    fd = openSync(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw Object.assign(new Error(`${file}: not a regular file`), { code: 'ENOTREG' });
    const from = stat.size > tail ? stat.size - tail : 0;
    const length = stat.size - from;
    const buffer = Buffer.alloc(length);
    let read = 0;
    while (read < length) {
      const got = readSync(fd, buffer, read, length - read, from + read);
      if (got === 0) break;
      read += got;
    }
    return { text: buffer.subarray(0, read).toString('utf8'), partial: from > 0 };
  } finally {
    closeSync(fd);
  }
}

// The rows of the window, in log order, or null when a line of it does not hold a JSON object: a torn or partly
// unreadable window proves nothing about what is owed, the direction review/residual-filed.mjs takes for the whole log.
// A window that starts inside a row drops that first line, and one that holds no whole line at all reads as unparsable.
function parseWindow({ text, partial }) {
  const lines = text.split('\n');
  if (partial) lines.shift();
  const rows = [];
  for (const line of lines) {
    if (line.trim() === '') continue;
    let value;
    try {
      value = JSON.parse(line);
    } catch {
      return null;
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
    rows.push(value);
  }
  // A window that holds no whole line at all, because the bound fell inside one long row: no first whole line was
  // found, so the window says nothing about what is owed.
  return partial && rows.length === 0 ? null : rows;
}
