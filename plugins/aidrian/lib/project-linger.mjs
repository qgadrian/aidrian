// The sessions of a project run that run on after their issue settled (lib/project-run-gate.mjs `next`, `start`, `wait`,
// and `end`). An issue settles when `wait` takes in the result its session handed over, often while that session is
// still finishing its last turn; it can also keep working for good. Every session a start held counts toward the run's
// caps until the host lists it ended, not only the one of an issue that runs:
//   - a held start (`outcome: 'started'`) whose issue no longer runs from it, and that no `gone` row records ended, is
//     settled (settledStarts): `next` prints `wait` while the host lists one as working (lingeringStarts), `start` exits
//     75 (a wait, not a refusal) while it meets one, and `end` refuses while one runs;
//   - `wait` writes a `linger` row the first time it meets one, and once LINGER_GRACE has passed since, stops its chain
//     and writes a `gone` row with `how: 'stopped'`; one the host lists as ended gets a `gone` row with `how: 'ended'`,
//     from `wait`, `start`, or `end`. A session that cannot be stopped gets a line each wait, as an overdue one does,
//     which names that session and the host's command that stops it by hand (notStopped);
//   - a `gone` row says the host listed the session ended: its work ended, not that the host let it go. A host can keep a
//     finished session until something stops it, so `wait` and `end` stop each one it still holds (releaseAttempts).
// The write-ahead row of a start asks settledStarts again under the ledger's lock, from the ledger alone, so no start
// passes beside a session the run still answers for.

import { SESSION_ID } from './handoff-markers.mjs';
import { plainLine } from './hidden-text.mjs';
import { backgroundHeld, hostName } from './hosts/index.mjs';
import { appendToRun, readRun } from './project-run.mjs';
import { issueChain, startRows, startsOf, timeOf } from './project-run-guard.mjs';
import { safely } from './session-start-gate.mjs';

// How long `wait` lets a session run on after its issue settled, from its `linger` row, before it stops it.
export const LINGER_GRACE = 2 * 60 * 1000;

const iso = (now) => new Date(now).toISOString();
const attemptOf = (row) => `${row.key}#${row.attempt}`;
const attemptName = (row) => `${row.key} attempt ${row.attempt}`;

// Whether every session of the chain a start record or row names, from `id` and `session`, is one the host lists as
// ended: true, false, or null when a listing gives no answer or the chain goes on past what was read (issueChain).
export function chainEnded({ cap, store, id, session, env, spawn, now }) {
  const { chain, complete } = issueChain(store, { id, child: session }, { now });
  if (!complete) return null;
  for (const member of chain) {
    const answer = safely(() => cap.ended({ id: member.id, session: member.session, env, run: spawn }));
    if (answer !== true) return answer === false ? false : null;
  }
  return true;
}

// The line about the session `member` of an issue's chain (stopChain) that the run could not stop, after `doing`, what
// it did first: `a session of it, <id>, ...could not be stopped; <how>`, with the id its start printed, the one the
// `started` line names, and how the Human stops it by hand, from the host adapter's `stopLine`
// (`capabilities.projectStart`, `cap`). An id of no session's shape (SESSION_ID) is neither printed nor passed to the
// adapter, and an answer of nothing but spaces, or one with a character no display text keeps (hidden-text.mjs plainLine), as a
// control, a line or paragraph separator, a bidirectional mark, or a zero-width character, is not printed: the line
// then points to the host's own command.
export function notStopped(cap, member, doing = '') {
  const id = shownId(member);
  const answer = id && typeof cap?.stopLine === 'function' ? safely(() => cap.stopLine({ id })) : null;
  const how = plainLine(answer);
  return `${sessionOfIt(id)} ${doing}could not be stopped; ${how ?? 'the host\'s own command stops it'}`;
}

// The id of the chain member `member` a line may print, or null for one of no session's shape; and how a line names it.
const shownId = (member) => (typeof member?.id === 'string' && SESSION_ID.test(member.id) ? member.id : null);
const sessionOfIt = (id) => `a session of it${id ? `, ${id},` : ''}`;

// Stops every session of the issue's chain from the start row `start` that the host does not list as ended: the first
// member, { id, session }, that still runs and could not be stopped, or null once every one runs no more.
export function stopChain({ cap, store, start, env, spawn, now }) {
  const { chain } = issueChain(store, start, { now });
  return chain.find((member) => safely(() => cap.ended({ id: member.id, session: member.session, env, run: spawn })) !== true
    && safely(() => cap.stop({ id: member.session ?? member.id, started: member.id, env, run: spawn })) !== true) ?? null;
}

// The held starts of the run `found` whose issue does not run from that very start, and that no `gone` row records
// ended: the sessions the run still answers for beside its running issues, from the ledger alone.
export function settledStarts(found) {
  const gone = new Set(found.rows.filter((row) => row.event === 'gone').map(attemptOf));
  return startRows(found).filter((row) => row.outcome === 'started' && !gone.has(attemptOf(row))
    && !(found.states.get(row.key)?.state === 'running' && startsOf(found, row.key).at(-1) === row));
}

// The settled starts of `found` whose chain the host does not list as ended (chainEnded is false, or gives no answer),
// read without writing anything, as `next` reads them; and the ones it lists as ended, as `ended`.
export function lingeringStarts({ found, store, cap, env, spawn, now }) {
  const lingering = [];
  const ended = [];
  for (const row of settledStarts(found)) {
    const answer = cap && typeof cap.ended === 'function' ? chainEnded({ cap, store, id: row.id, session: row.child, env, spawn, now }) : null;
    (answer === true ? ended : lingering).push(row);
  }
  return { lingering, ended };
}

// Stops each session the host `host` still holds of an attempt of the run `found` that a `gone` row records ended, as
// `wait` and `end` do: one read of which members of those attempts' chains it holds (hosts/index.mjs backgroundHeld),
// then, member by member, whether the host still lists each held one as ended, and at once the project start's `stop`
// (`cap`) for it, so one that works or waits on a response again, as while a person's turn runs in it, is left alone. A
// host with no conditional stop leaves the moment between that read and its stop. It writes no row. Returns { lines,
// unread }, where `lines` holds, for each attempt with such a member:
//   - `not released KEY attempt N: ` and notStopped's text for the first that did not stop; else `released KEY attempt N`
//     once each held member ended and stopped, so never while one still works, or the host cannot say whether it ended;
//   - `resumed KEY attempt N: ` and a text for the first the host lists as not ended, beside any `not released` line. It
//     only reports: that member is left alone, and no row says so;
// and, once for each reason, `note sessions: <host name>: <reason>` when the host cannot say now which it holds, or whether one it holds
// ended, or, of an attempt of a parked issue, when its chain may go on past what was read (issueChain) or the host
// cannot say whether it holds a member: the driver merges the pull requests of parked issues alone, so such an attempt of any
// other issue repeats no note each wait. A start record the sweep removed after its day reads as none, which hides no
// session: an issue's session is confined, so it starts no continuation (handoff-continue.mjs CONFINED_ISSUE). A member still listed as not ended within LINGER_GRACE of `wait`'s own stop of its chain (`gone`, `how:
// 'stopped'`) counts as one it cannot say of, as the listing may not show that stop yet; any other `gone` row is
// written once the host listed the chain ended, so a member not ended after it runs again. `unread` names, as `KEY
// attempt N`, each attempt it could not read and prints no `released` or `not released` line of: every one when the
// host cannot say which it holds, else one with a session that may have ended, or may be held unseen. A host that by
// design holds no such session, and a member it answers false for, stops nothing and prints nothing.
export function releaseAttempts({ found, store, cap, host, env, spawn, now }) {
  const gone = new Map(found.rows.filter((row) => row.event === 'gone').map((row) => [attemptOf(row), row]));
  const attempts = startRows(found).filter((row) => row.outcome === 'started' && gone.has(attemptOf(row)))
    .map((row) => ({ row, ...issueChain(store, row, { now }) }));
  const stopping = (row) => gone.get(attemptOf(row)).how === 'stopped' && now - timeOf(gone.get(attemptOf(row))) < LINGER_GRACE;
  if (attempts.length === 0) return { lines: [], unread: [] };
  const read = backgroundHeld(host, { sessions: attempts.flatMap(({ chain }) => chain), env, run: spawn });
  if (read.problem) return { lines: [`note sessions: ${hostName(host)}: ${read.problem}`], unread: attempts.map(({ row }) => attemptName(row)) };
  if (!read.held) return { lines: [], unread: [] };
  const lines = [];
  const unread = [];
  let unsure = false;
  let unseen = false;
  let first = 0;
  for (const { row, chain, complete } of attempts) {
    const answers = read.held.slice(first, first + chain.length);
    const held = chain.filter((_, index) => answers[index] === true);
    first += chain.length;
    const blind = (!complete || answers.includes(null)) && found.states.get(row.key)?.state === 'parked';
    unseen ||= blind;
    if (held.length === 0 && !blind) continue;
    const stuck = [];
    const working = [];
    let stopped = 0;
    let unknown = false;
    for (const member of held) {
      const ended = safely(() => cap.ended({ id: member.id, session: member.session, env, run: spawn }));
      if (ended === false && !stopping(row)) working.push(member);
      else unknown ||= ended !== true;
      if (ended !== true) continue;
      if (safely(() => cap.stop({ id: member.session ?? member.id, started: member.id, env, run: spawn })) === true) stopped += 1;
      else stuck.push(member);
    }
    unsure ||= unknown;
    const attempt = attemptName(row);
    if (stuck.length > 0) lines.push(`not released ${attempt}: ${notStopped(cap, stuck[0], 'stayed with the host after its work ended and ')}`);
    else if (unknown || blind) unread.push(attempt);
    else if (stopped === held.length) lines.push(`released ${attempt}`);
    if (working.length > 0) lines.push(`resumed ${attempt}: ${sessionOfIt(shownId(working[0]))} runs again or waits on a response after its work ended, so it was left alone`);
  }
  if (unsure) lines.push(`note sessions: ${hostName(host)}: ${UNSURE}`);
  if (unseen) lines.push(`note sessions: ${hostName(host)}: ${UNSEEN}`);
  return { lines, unread };
}

// The attempts of the run `found` that a `gone` row records ended and whose session may still run, as `KEY#N`, for the
// order project-run-gate.mjs revokeSwitches writes in, read before anything of the pass is written: the read
// releaseAttempts makes of which members of those attempts' chains the host holds, and nothing stopped or written. Each
// attempt whose issue chain may go on past what was read (issueChain), or with a member the host holds, ended or not,
// since it may run again until the release stops it, or cannot say of, whatever its issue's state; every one when the
// host cannot say which it holds. A host that by design holds no such session names none.
export function mayRunAttempts({ found, store, host, env, spawn, now }) {
  const gone = new Set(found.rows.filter((row) => row.event === 'gone').map(attemptOf));
  const attempts = startRows(found).filter((row) => row.outcome === 'started' && gone.has(attemptOf(row)))
    .map((row) => ({ row, ...issueChain(store, row, { now }) }));
  if (attempts.length === 0) return [];
  const read = backgroundHeld(host, { sessions: attempts.flatMap(({ chain }) => chain), env, run: spawn });
  if (read.problem) return attempts.map(({ row }) => attemptOf(row));
  if (!read.held) return [];
  const running = [];
  let first = 0;
  for (const { row, chain, complete } of attempts) {
    const answers = read.held.slice(first, first + chain.length);
    first += chain.length;
    if (!complete || answers.some((answer) => answer !== false)) running.push(attemptOf(row));
  }
  return running;
}

// Why a held session of a settled attempt was left alone when the host's listing gave no answer whether it ended.
const UNSURE = 'it holds a session of a settled attempt and cannot say now whether that session ended, so it was left alone';

// Why the host may hold a session of a parked issue's attempt that no line names.
const UNSEEN = 'not every session of a parked issue\'s attempt could be looked up, so it may still hold one';

// The line a settled start's session that runs on prints in `next` and `wait`.
export const lingerLine = (row) => `lingering ${row.key} attempt ${row.attempt}`;

// Why the run `found` may start no session now, from the ledger alone, or null: a settled start no `gone` row closed.
export function lingerProblem(found) {
  const [row] = settledStarts(found);
  return row ? `the session of ${row.key} attempt ${row.attempt} runs on after its issue settled; \`aidrian project wait ${found.init.run}\` waits for it, and stops it once ${LINGER_GRACE / 60_000} minutes have passed` : null;
}

// Settles the sessions of the run `run` that run on after their issue settled, as `start`, `end`, and (with `wait`)
// `wait` do: each the host lists as ended gets a `gone` row. With `wait`, each other gets a `linger` row the first time,
// and once LINGER_GRACE has passed since that row, its chain is stopped and it gets a `gone` row too. Returns { lines,
// lingering }: a line for each one `wait` saw run on that runs no more (`lingered KEY attempt N ended|stopped`), or that
// could not be stopped, and the start rows still running on.
export function settleLingering({ state, run, store, cap, env, spawn, now, wait = false }) {
  const found = readRun(state, run);
  if (found.problem) return { lines: [], lingering: [], problem: found.problem };
  const { lingering, ended } = lingeringStarts({ found, store, cap, env, spawn, now });
  const lingered = new Map(found.rows.filter((row) => row.event === 'linger' && Number.isFinite(timeOf(row))).map((row) => [attemptOf(row), timeOf(row)]));
  const lines = [];
  const still = [];
  for (const row of ended) {
    if (gone(state, run, row, 'ended', now) && lingered.has(attemptOf(row)) && wait) lines.push(`lingered ${row.key} attempt ${row.attempt} ended`);
  }
  for (const row of lingering) {
    if (!wait) {
      still.push(row);
      continue;
    }
    const since = lingered.get(attemptOf(row));
    if (since === undefined) {
      safely(() => appendToRun(state, run, (fresh) => (fresh.rows.some((each) => each.event === 'linger' && attemptOf(each) === attemptOf(row)) ? { rows: [] } : { rows: [{ event: 'linger', key: row.key, attempt: row.attempt, at: iso(now) }] })));
      still.push(row);
      continue;
    }
    if (now - since < LINGER_GRACE) {
      still.push(row);
      continue;
    }
    const stuck = stopChain({ cap, store, start: row, env, spawn, now });
    if (stuck) {
      lines.push(`lingered ${row.key} attempt ${row.attempt}: ${notStopped(cap, stuck, 'ran on after its issue settled and ')}`);
      still.push(row);
      continue;
    }
    if (gone(state, run, row, 'stopped', now)) lines.push(`lingered ${row.key} attempt ${row.attempt} stopped`);
    else still.push(row);
  }
  return { lines, lingering: still };
}

// Writes the `gone` row of the start row `row`, once: whether the ledger holds one now.
function gone(state, run, row, how, now) {
  const written = safely(() => appendToRun(state, run, (fresh) => (fresh.rows.some((each) => each.event === 'gone' && attemptOf(each) === attemptOf(row))
    ? { rows: [] }
    : { rows: [{ event: 'gone', key: row.key, attempt: row.attempt, how, at: iso(now) }] })));
  return Boolean(written && !written.problem);
}
