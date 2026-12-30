// `aidrian report dispatches`: each dispatch of the window against what it left in the repository, rather than against
// whether it is alive. A dispatcher reads its own report from rows it already has: the dispatch log says which agent it
// dispatched and whether a stop row ever ended it (docs/dispatch-log.md), the session's pull request ledger says which
// branch and which pull request that agent's own shell wrote, under its `agentId` (docs/hooks.md#session-ledger), and
// git and the forge say what became of them. So a dispatch that stopped with a commit no remote holds, or with a draft
// nobody marked ready, is a shape this view names from outside the dispatch, while its transcript stays its own.
// It judges no signal against a threshold: it lists and ranks, and the reader acts.
//
// This module starts no process: report-dispatch-reads.mjs holds the three readers, report.mjs is the command.

import { isRefName } from './git.mjs';
import { hasHidden } from './hidden-text.mjs';

// What a dispatch's artifacts say about it, worst first. `unpushed` is work one worktree alone holds; `unknown` is a
// dispatch an artifact of which could not be read at all; `draft` is work pushed and reviewed that nobody marked ready;
// `none` is a dispatch with no artifact at all; `pushed` is anything else.
// Whether a stop row ended the dispatch is a field of its own, not a state: an agent that reported and left a commit
// behind is the same stranded work as one that never reported, which is why the two are read apart.
export const STATES = Object.freeze(['unpushed', 'unknown', 'draft', 'none', 'pushed']);

// The states that are a loose end whoever reported: the reader acts on these even where the dispatch ended.
export const LOOSE = Object.freeze(['unpushed', 'unknown', 'draft']);

// What each state means in the view's own words, after the dispatch's own line.
const WORDS = Object.freeze({
  unpushed: 'work only this worktree holds',
  unknown: 'an artifact of its own could not be read',
  draft: 'pushed, and its pull request is still a draft',
  none: 'no branch and no pull request',
  pushed: 'pushed, with no draft of its own',
});

// The most dispatches one view reconciles, newest first: each one costs a git call or four, and a window wide enough to
// hold hundreds is a window nobody is reconciling a turn's work against. The view says when the cap cut the list.
export const MAX_DISPATCHES = 64;

// A branch no reader answered for: nothing is known, so no state reads it as pushed.
const UNREAD_BRANCH = Object.freeze({ local: null, pushed: null, unpushed: null, dirty: null, behind: null, worktree: null, failed: false });

// Whether the host reported the call itself as finished, so its result reached the dispatcher with no stop row of its
// own: Claude Code's `completed` status, and any call the host gave a wall time for. A background dispatch has neither.
const reportedDone = (row) => row.status === 'completed' || Number.isFinite(row.duration_ms);

// A branch name this view may pass to git: the ledger's own check (lib/session-prs.mjs), repeated where the name leaves
// this module for a command.
export const readableBranch = (branch) => typeof branch === 'string' && isRefName(branch) && !hasHidden(branch);

// The dispatch rows of `rows` since `sinceMs`, newest first, and `session` alone when it is given. A row with no
// `agent_id` names no run to reconcile, so it is left out, and so is a row whose dispatcher was a subagent while
// `mainOnly` holds: a subagent's own dispatches are its business, not its dispatcher's. A row written before
// `main_thread` existed carries none, and stays.
function dispatchRows(rows, { sinceMs, session, mainOnly }) {
  return rows
    .filter((row) => row.event === 'dispatch' && Date.parse(row.ts) >= sinceMs && typeof row.agent_id === 'string')
    .filter((row) => (session === null || row.session_id === session) && (!mainOnly || row.main_thread !== false))
    .sort((a, b) => Date.parse(b.ts) - Date.parse(a.ts));
}

// The last time each agent stopped, by `agent_id`: a dispatch with one has ended, whatever its own row says.
function stopTimes(rows) {
  const stops = new Map();
  for (const row of rows) {
    if (row.event !== 'stop' || typeof row.agent_id !== 'string') continue;
    stops.set(row.agent_id, Math.max(stops.get(row.agent_id) ?? -Infinity, Date.parse(row.ts)));
  }
  return stops;
}

// What `agentId`'s own shell wrote in `ledger`: `{ branches, numbers }`, each keyed by the artifact with the time and
// place of its newest row. A branch comes with the folder of that row, which is the worktree the agent worked in; a
// number comes with its repository, which the forge answers for. A branch git would refuse is in neither, as the
// ledger's own readers leave it out.
function artifactsOf(ledger, agentId) {
  const branches = new Map();
  const numbers = new Map();
  const keep = (held, at) => held === undefined || held.at <= at;
  for (const row of ledger) {
    const at = Date.parse(row?.at);
    if (row?.agentId !== agentId || !Number.isFinite(at)) continue;
    const place = { at, host: row.host, path: row.path };
    if (readableBranch(row.branch) && keep(branches.get(row.branch), at)) {
      branches.set(row.branch, { ...place, cwd: typeof row.cwd === 'string' ? row.cwd : null });
    }
    if (Number.isSafeInteger(row.number) && row.number > 0 && keep(numbers.get(row.number), at)) numbers.set(row.number, place);
  }
  return { branches, numbers };
}

// The state of one dispatch, from its artifacts: one of STATES, in their order. A read that failed decides nothing, so
// a branch whose facts could not be read never reads as pushed, and a pull request the forge did not answer for never
// reads as ready: such a dispatch is `unknown`, which says the view has no reading of it rather than a good one.
function stateOf({ ledgerUnread, branches, changes }) {
  if (branches.some((branch) => branch.unpushed > 0 || branch.dirty === true)) return 'unpushed';
  if (ledgerUnread || branches.some((branch) => branch.failed) || changes.some((change) => change.unread)) return 'unknown';
  if (changes.some((change) => change.draft === true && change.state === 'open')) return 'draft';
  if (branches.length === 0 && changes.length === 0) return 'none';
  return 'pushed';
}

// How long the dispatch has been quiet: from the newest of its dispatch row, its last stop row, and its last ledger row
// to `now`. It is the age of the last thing it wrote, never a reading of whether it runs, which no row holds.
const quietMs = (now, times) => now - Math.max(...times.filter(Number.isFinite));

// One dispatch row with what it left behind, over the readers `read`. `ledgerUnread` is the session's whole ledger
// failing to read: every artifact of this dispatch is then unknown, never none, since "no branch and no pull request"
// is itself a finding and must come from a ledger that answered.
function runOf(row, { ledger, ledgerUnread, stopped, read, now }) {
  const { branches, numbers } = artifactsOf(ledger, row.agent_id);
  const facts = [...branches].map(([branch, { cwd }]) => ({
    branch, cwd, ...(read.branch ? read.branch({ branch, cwd }) ?? { ...UNREAD_BRANCH, failed: true } : UNREAD_BRANCH),
  }));
  const refs = [...numbers].map(([number, { host, path: repoPath }]) => ({ host, path: repoPath, number, branch: null, rank: null }));
  const answers = refs.length && read.changes ? read.changes(refs) : [];
  const changes = refs.map((ref, index) => changeFacts(ref, Array.isArray(answers) ? answers[index] ?? null : null));
  const ended = stopped !== undefined || reportedDone(row);
  const times = [Date.parse(row.ts), stopped, ...[...branches.values(), ...numbers.values()].map(({ at }) => at)];
  return {
    session_id: row.session_id,
    agent_id: row.agent_id,
    agent_type: row.agent_type ?? null,
    description: typeof row.description === 'string' ? row.description : null,
    at: row.ts,
    background: row.background === true,
    ended,
    ended_at: stopped === undefined ? null : new Date(stopped).toISOString(),
    quiet_ms: quietMs(now, times),
    state: stateOf({ ledgerUnread, branches: facts, changes }),
    ledger_read: !ledgerUnread,
    branches: facts,
    changes,
  };
}

// Each dispatch of the window with what it left behind, worst first (STATES, then the longest quiet first):
// `{ session, sessions, dispatches, unread }`.
//
// `read` holds the readers report-dispatch-reads.mjs supplies, each of which may answer null for a read that failed:
// `ledger(sessionId)` the session's pull request ledger rows, `branch({ branch, cwd })` one branch's git facts
// `{ pushed, unpushed, dirty, behind, worktree }`, and `changes(refs)` the forge's row per pull request, in order.
// Without a reader the view still ranks what the log alone shows; `unread` names each kind of read that failed.
export function summarizeDispatches(rows, { sinceMs = 0, session = null, now = Date.now(), mainOnly = true, read = {} } = {}) {
  const found = dispatchRows(rows, { sinceMs, session, mainOnly });
  const dispatches = found.slice(0, MAX_DISPATCHES);
  const stops = stopTimes(rows);
  const sessions = [...new Set(dispatches.map((row) => row.session_id))];
  const ledgers = new Map(sessions.map((id) => [id, read.ledger ? read.ledger(id) : []]));
  const unread = new Set();
  if (sessions.some((id) => ledgers.get(id) === null)) unread.add('a pull request ledger');
  const runs = dispatches.map((row) => runOf(row, {
    ledger: ledgers.get(row.session_id) ?? [],
    ledgerUnread: ledgers.get(row.session_id) === null,
    stopped: stops.get(row.agent_id),
    read,
    now,
  }));
  for (const run of runs) {
    if (run.branches.some((branch) => branch.failed)) unread.add('git');
    if (run.changes.some((change) => change.unread)) unread.add('the forge');
  }
  // Worst first: the artifact shape, then a dispatch no stop ended before one that reported, then the longest quiet.
  runs.sort((a, b) => STATES.indexOf(a.state) - STATES.indexOf(b.state) || Number(a.ended) - Number(b.ended) || b.quiet_ms - a.quiet_ms);
  return { session, sessions, dispatches: runs, cut: found.length - dispatches.length, unread: [...unread].sort() };
}

// One pull request as the view holds it, from the forge's row or from the absence of one. `unread` is a ref the forge
// was asked about and did not answer: its draft state is unknown, never "not a draft".
function changeFacts(ref, row) {
  const base = { number: ref.number, repo: `${ref.host}/${ref.path}` };
  if (row === null || typeof row !== 'object') return { ...base, state: null, draft: null, checks: null, unread: true };
  return { ...base, state: row.state ?? null, draft: row.isDraft === true, checks: row.checks ?? null, unread: false };
}

// `5h20m`, `20m`, or `0m`: how long a dispatch has been quiet, to the minute.
export function quietFor(ms) {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}m`;
}

// One branch's line: what the remote does not have, what no commit holds, and how far behind the base it is.
function branchLine({ branch, local, pushed, unpushed, dirty, behind, failed }) {
  if (failed) return `${branch}: git could not read it`;
  if (local === false) return `${branch}: gone from this checkout${pushed === true ? ', still on the remote' : ''}`;
  const parts = [];
  if (unpushed === null && pushed === false) parts.push('never pushed');
  else if (unpushed === null) parts.push('commits not counted');
  else if (unpushed > 0) parts.push(`${unpushed} commit${unpushed === 1 ? '' : 's'} the remote does not have`);
  else parts.push('pushed');
  if (dirty === true) parts.push('uncommitted changes');
  if (Number.isFinite(behind) && behind > 0) parts.push(`${behind} behind the base branch`);
  return `${branch}: ${parts.join(', ')}`;
}

// One pull request's line: its state, whether it is still a draft, and its checks.
function changeLine({ number, state, draft, checks, unread }) {
  if (unread) return `pull request ${number}: the forge did not answer`;
  const counts = checks === null ? '' : `, ${checks.passed} passed / ${checks.failed} failed / ${checks.pending} pending`;
  return `pull request ${number}: ${state ?? 'state unknown'}${draft ? ', draft' : ''}${counts}`;
}

// Whether a dispatch is settled: its stop row reached the dispatcher and it left nothing hanging in the repository.
export const settled = (run) => run.ended && !LOOSE.includes(run.state);

// One dispatch: its agent and task, whether a stop row ended it and how long it has been quiet, then a line per branch
// and pull request. The quiet is on every line, ended or not: an agent whose report came an hour ago and whose commit
// is still in its worktree is as unlanded as one that never reported.
function runLines(run, place) {
  const task = run.description === null ? '' : ` "${run.description}"`;
  const ended = run.ended ? `ended ${run.ended_at ?? 'with its own report'}` : 'no stop row';
  const head = `  ${place}. ${run.agent_type ?? 'an agent'}${task} (${run.agent_id}), dispatched ${run.at}, ${ended}, quiet ${quietFor(run.quiet_ms)}: ${WORDS[run.state]}`;
  return [head, ...run.branches.map((branch) => `     ${branchLine(branch)}`), ...run.changes.map((change) => `     ${changeLine(change)}`)];
}

// The view's text: every dispatch that is not settled, worst first, then the settled ones counted.
export function formatDispatches(summary, { file, since, notes = [] } = {}) {
  const { dispatches, sessions, session } = summary;
  const counted = `${sessions.length} session${sessions.length === 1 ? '' : 's'}`;
  const scope = session === null ? counted : `session ${session}`;
  const lines = [`Dispatches, from ${file}, since ${since}: ${dispatches.length} in ${scope}`, ...notes];
  const open = dispatches.filter((run) => !settled(run));
  if (!dispatches.length) lines.push('No dispatch in the window: nothing to reconcile.');
  else if (!open.length) lines.push(`Every dispatch ended and left nothing hanging: ${dispatches.length}.`);
  else {
    lines.push(`Not settled, worst first: ${open.length}`);
    open.forEach((run, index) => lines.push(...runLines(run, index + 1)));
    const done = dispatches.length - open.length;
    if (done) lines.push(`Ended, with nothing left behind: ${done}`);
  }
  if (summary.cut) lines.push(`Partial: ${summary.cut} older dispatch${summary.cut === 1 ? '' : 'es'} in the window are not here; the newest ${MAX_DISPATCHES} are.`);
  if (summary.unread.length) lines.push(`Partial: ${summary.unread.join(' and ')} could not be read, so a dispatch may be missing an artifact here.`);
  return lines.join('\n');
}
