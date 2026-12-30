// `aidrian report dispatches`: each dispatch of the window against what it left in the repository, rather than against
// whether it is alive. A dispatcher reads its own report from rows it already has: the dispatch log says which agent it
// dispatched and whether a stop ever ended it (docs/dispatch-log.md), the session's pull request ledger says which
// branch and which pull request that agent's own commands recorded, under its `agentId` (docs/hooks.md#session-ledger), and
// git and the forge say what became of them. So a dispatch that stopped with a commit no remote holds, or with a draft
// nobody marked ready, is a shape this view names from outside the dispatch, while its transcript stays its own.
// It judges no signal against a threshold: it lists and ranks, and the reader acts.
//
// This module starts no process: report-dispatch-reads.mjs holds the readers, report.mjs is the command.

import { isRefName } from './git.mjs';
import { hasHidden, HIDDEN } from './hidden-text.mjs';

// What a dispatch's artifacts say about it, worst first. `unpushed` is work one worktree alone holds; `unknown` is a
// dispatch an artifact of which could not be read; `draft` is work pushed and reviewed that nobody marked ready;
// `none` is a dispatch with no branch and no pull request in the ledger; `pushed` is anything else.
// Whether a stop row ended the dispatch is a field of its own, not a state: an agent that reported and left a commit
// behind is the same stranded work as one that never reported, which is why the two are read apart.
export const STATES = Object.freeze(['unpushed', 'unknown', 'draft', 'none', 'pushed']);

// The states that are a loose end whoever reported: the reader acts on these even where the dispatch ended.
export const LOOSE = Object.freeze(['unpushed', 'unknown', 'draft']);

// What each state means in the view's own words, after the dispatch's own line. `none` says what the ledger holds, not
// what the dispatch did: the ledger records a branch from a push or a `gh pr` call, so an agent that committed and
// never pushed has no row of its own here, and the worktrees line below the list is where such work shows.
const WORDS = Object.freeze({
  unpushed: 'work only this worktree holds',
  unknown: 'an artifact of its own could not be read',
  draft: 'pushed, and its pull request is still a draft',
  none: 'no branch and no pull request recorded',
  pushed: 'pushed, with no draft of its own',
});

// The most dispatches one view reconciles, newest first: each one costs a git call or four, and a window wide enough to
// hold hundreds is a window nobody is reconciling a turn's work against. The view says when the cap cut the list.
export const MAX_DISPATCHES = 64;

// The most worktrees the line below the list names, worst first: a repository worked in for a while holds the
// checkouts of many finished tasks, and the ones a reader acts on are the ones holding the most.
export const MAX_WORKTREES = 10;

// The longest text from a row this view prints, in code points, and what it keeps: a description, an agent type and an
// id are written by a model or a host and shown to a reader as they are, so a control character or a newline in one
// could forge a row of this report (`displayText` in lib/session-snapshot.mjs keeps the same promise for the snapshot).
const DISPLAY_CAP = 120;
// A path is longer than a name and is printed whole, as the snapshot's own path cap allows (DISPLAY_CAPS.path).
const PATH_CAP = 1024;
export const displayed = (text, cap = DISPLAY_CAP) => [...String(text).replace(HIDDEN, '')].slice(0, cap).join('');

// A branch no reader answered for: nothing is known, so no state reads it as pushed.
const UNREAD_BRANCH = Object.freeze({ local: null, pushed: null, unpushed: null, dirty: null, behind: null, worktree: null, foreign: false, failed: false });

// Whether the host reported the call itself as finished, so its result reached the dispatcher with no stop row of its
// own: Claude Code's `completed` status, and any call the host gave a wall time for. A background dispatch has neither.
const reportedDone = (row) => row.status === 'completed' || Number.isFinite(row.duration_ms);

// A branch name this view may pass to git: the ledger's own check (lib/session-prs.mjs), repeated where the name leaves
// this module for a command.
export const readableBranch = (branch) => typeof branch === 'string' && isRefName(branch) && !hasHidden(branch);

// How a repository is named in a key and in the view: `github.com/owner/name`, as the ledger holds its two fields, and
// null for a row that names none, as a worktree row of a checkout with no origin.
const repoOf = (row) => (typeof row?.host === 'string' && typeof row?.path === 'string' ? `${row.host}/${row.path}` : null);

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

// Which agent a row is of, within its session: an id is only an id inside the session that holds it, so a stop of one
// session never reaches a dispatch of another, however the hosts mint their ids.
const agentKey = (row) => `${row.session_id}\n${row.agent_id}`;

// The turns of each agent, oldest first: every `dispatch` row of the log, not only the ones this view lists, so a turn
// the window or `main_thread` left out still owns its own stop.
function turnsOf(rows) {
  const turns = new Map();
  for (const row of rows) {
    if (row.event !== 'dispatch' || typeof row.agent_id !== 'string') continue;
    const at = Date.parse(row.ts);
    if (Number.isFinite(at)) turns.set(agentKey(row), [...(turns.get(agentKey(row)) ?? []), at]);
  }
  for (const [key, starts] of turns) turns.set(key, starts.sort((a, b) => a - b));
  return turns;
}

// The turn of `key` that a thing at `at` belongs to, or null: the newest dispatch of that agent at or before it.
const turnAt = (turns, key, at) => turns.get(key)?.filter((start) => start <= at).at(-1) ?? null;

// When each dispatch ended, by the dispatch row itself. A stop the hook sent the agent back at ended nothing
// ([`stop`](docs/dispatch-log.md): `sent_back` true, with its causes), so it is no stop here. A resumed agent keeps its
// id and writes another dispatch row, so each stop belongs to the newest dispatch of that agent at or before it, and
// the first stop that belongs to a dispatch is the one that ended it: a stop before a dispatch is an earlier turn's,
// and a later turn's stop never ends a dispatch that was left with none.
function endTimes(rows, turns) {
  const ends = new Map();
  for (const row of rows) {
    if (row.event !== 'stop' || typeof row.agent_id !== 'string' || row.sent_back === true) continue;
    const at = Date.parse(row.ts);
    const turn = Number.isFinite(at) ? turnAt(turns, agentKey(row), at) : null;
    if (turn === null) continue;
    const key = `${agentKey(row)}\n${turn}`;
    ends.set(key, Math.min(ends.get(key) ?? Infinity, at));
  }
  return (row) => ends.get(`${agentKey(row)}\n${Date.parse(row.ts)}`) ?? null;
}

// What one turn of `agentId` recorded in `ledger`: `{ branches, numbers }`, each keyed by its repository and the
// artifact together, since a number is a repository's own and two repositories hold branches of one name. A branch
// comes with the folder of its newest row, which is the worktree that turn worked in, and with the `rank` that row's
// kind gives a forge lookup, as the snapshot's own refs carry it (lib/session-prs.mjs sessionRefs). A branch git would
// refuse is in neither, as the ledger's own readers leave it out.
// `window` is the turn's own span, `[from, to)`: a ledger row carries an agent and no turn, so a row belongs to the
// newest turn at or before it, as a stop does, and the draft one turn left is no artifact of the next turn's task.
const RANKS = Object.freeze({ created: 'own', pushed: 'own', touched: 'open' });
function artifactsOf(ledger, agentId, [from, to] = [-Infinity, Infinity]) {
  const branches = new Map();
  const numbers = new Map();
  const keep = (held, at) => held === undefined || held.at <= at;
  for (const row of ledger) {
    const at = Date.parse(row?.at);
    if (row?.agentId !== agentId || !Number.isFinite(at) || at < from || at >= to) continue;
    const place = { at, host: row.host, path: row.path, repo: repoOf(row) };
    if (readableBranch(row.branch) && keep(branches.get(`${place.repo}\n${row.branch}`), at)) {
      branches.set(`${place.repo}\n${row.branch}`, { ...place, branch: row.branch, cwd: typeof row.cwd === 'string' ? row.cwd : null, rank: RANKS[row.kind] ?? 'own' });
    }
    if (Number.isSafeInteger(row.number) && row.number > 0 && keep(numbers.get(`${place.repo}#${row.number}`), at)) {
      numbers.set(`${place.repo}#${row.number}`, { ...place, number: row.number });
    }
  }
  return { branches: [...branches.values()], numbers: [...numbers.values()] };
}

// The state of one dispatch, from its artifacts: one of STATES, in their order. A read that failed decides nothing, so
// a branch whose facts could not be read never reads as pushed, and a pull request the forge did not answer for never
// reads as ready: such a dispatch is `unknown`, which says the view has no reading of it rather than a good one.
function stateOf({ ledgerUnread, branches, changes }) {
  if (branches.some((branch) => branch.unpushed > 0 || branch.dirty === true)) return 'unpushed';
  if (ledgerUnread || branches.some((branch) => branch.failed || branch.foreign) || changes.some((change) => change.unread)) return 'unknown';
  if (changes.some((change) => change.draft === true && change.state === 'open')) return 'draft';
  if (branches.length === 0 && changes.length === 0) return 'none';
  return 'pushed';
}

// How long the dispatch has been quiet: from the newest of its dispatch row, the stop that ended it, and its last
// ledger row to `now`. It is the age of the last thing it wrote, never a reading of whether it runs, which no row holds.
const quietMs = (now, times) => now - Math.max(...times.filter(Number.isFinite));

// Whether a dispatch is settled: a stop row ended it and it left nothing hanging in the repository.
export const settled = (run) => run.ended && !LOOSE.includes(run.state);

// One pull request as the view holds it, from the forge's row, or the absence of one read by what was asked for. A
// branch ref the forge answers nothing for is a branch with no pull request, which is no entry and no failure; a number
// ref it answers nothing for is a pull request the ledger recorded and the forge did not describe, which is unread: its
// draft state is unknown, never "not a draft". `failed` is the one call itself failing, which leaves every ref unread.
// A branch ref that resolved carries that branch, so the reader sees which artifact answered.
function changeFacts(ref, row, { failed, asked }) {
  const base = { number: ref.number, repo: ref.repo, branch: ref.branch ?? null };
  const answered = row !== null && row !== undefined && typeof row === 'object';
  if (!answered && !failed && asked && ref.number === null) return null;
  if (!answered) return { ...base, state: null, draft: null, checks: null, unread: true };
  // The forge resolves a fork's branch to the pull request on its parent, so the repository of the answer is the pull
  // request's own, and the ref's is kept only as what was looked up.
  const repo = typeof row.host === 'string' && typeof row.repo === 'string' ? `${row.host}/${row.repo}` : base.repo;
  return { ...base, repo, number: row.number ?? ref.number, state: row.state ?? null, draft: row.isDraft === true, checks: row.checks ?? null, unread: false };
}

// The refs of every dispatch, deduped across them, in one list for one forge call: each branch, with the `rank` its
// newest ledger row gives, and each number. A branch resolves to its pull request through the adapter, so a draft
// opened by a call no ledger row names still shows, as long as some row named its branch.
function refsOf(runs) {
  const refs = new Map();
  for (const { branches, numbers } of runs) {
    for (const branch of branches) refs.set(`${branch.repo}\n${branch.branch}`, { host: branch.host, path: branch.path, number: null, branch: branch.branch, rank: branch.rank, repo: branch.repo });
    for (const number of numbers) refs.set(`${number.repo}#${number.number}`, { host: number.host, path: number.path, number: number.number, branch: null, rank: null, repo: number.repo });
  }
  return [...refs];
}

// The forge's answer per ref key, from one call over every dispatch's refs. A call that throws leaves every ref unread;
// one that answered for fewer refs than it was given, as the adapter's own cap leaves it, leaves the rest of the
// numbers unread and the rest of the branches with no pull request found, which is what a null answer means there.
function changesOf(runs, read) {
  const refs = refsOf(runs);
  if (refs.length === 0 || !read.changes) return new Map();
  let answers = [];
  let failed = false;
  try {
    answers = read.changes(refs.map(([, ref]) => ref));
    if (!Array.isArray(answers)) failed = true;
  } catch {
    failed = true;
  }
  const found = new Map();
  refs.forEach(([key, ref], index) => {
    // A ref past the end of the answer was never asked about: the adapter's own cap cuts the refs it sends
    // (`changesState`), so nothing there says a branch has no pull request.
    const asked = Array.isArray(answers) && index < answers.length;
    const facts = changeFacts(ref, asked ? answers[index] ?? null : null, { failed, asked });
    if (facts !== null) found.set(key, facts);
  });
  return found;
}

// The pull requests of one dispatch, from the answers to its own refs, deduped by the pull request they resolved to: a
// branch ref and a number ref that name one pull request print once, and an unread ref keeps its own line.
function changesFor({ branches, numbers }, answers) {
  const found = new Map();
  for (const key of [...numbers.map((number) => `${number.repo}#${number.number}`), ...branches.map((branch) => `${branch.repo}\n${branch.branch}`)]) {
    const change = answers.get(key);
    if (change === undefined) continue;
    const id = change.unread ? key : `${change.repo}#${change.number}`;
    if (!found.has(id)) found.set(id, change);
  }
  return [...found.values()];
}

// One dispatch row with what it left behind, over the readers `read`. `ledgerUnread` is the session's whole ledger
// failing to read: every artifact of this dispatch is then unknown, never none, since "no branch and no pull request"
// is itself a finding and must come from a ledger that answered.
function runOf(row, { ledger, ledgerUnread, stopped, window, now }) {
  const { branches, numbers } = artifactsOf(ledger, row.agent_id, window);
  return {
    session_id: row.session_id,
    agent_id: row.agent_id,
    agent_type: row.agent_type ?? null,
    description: typeof row.description === 'string' ? row.description : null,
    at: row.ts,
    background: row.background === true,
    ended: stopped !== null || reportedDone(row),
    ended_at: stopped === null ? null : new Date(stopped).toISOString(),
    quiet_ms: quietMs(now, [Date.parse(row.ts), stopped, ...[...branches, ...numbers].map(({ at }) => at)]),
    ledger_read: !ledgerUnread,
    ledgerUnread,
    branches,
    numbers,
  };
}

// The git facts of every branch the dispatches named, by its key, each read once however many dispatches touched it.
// `trees` is the checkout git lists for a branch now, by branch name: a ledger row's folder is where that push ran,
// which a worktree removed and made again elsewhere no longer is, so the current checkout is what is read and the row's
// folder stands in only where git lists none.
function branchFacts(runs, read, trees) {
  const facts = new Map();
  for (const { branches } of runs) {
    for (const branch of branches) {
      const key = `${branch.repo}\n${branch.branch}`;
      if (facts.has(key)) continue;
      const cwd = trees.get(branch.branch) ?? branch.cwd;
      const answer = read.branch ? read.branch({ ...branch, cwd }) ?? { ...UNREAD_BRANCH, failed: true } : UNREAD_BRANCH;
      facts.set(key, { branch: branch.branch, repo: branch.repo, cwd, ...answer });
    }
  }
  return facts;
}

// The checkouts git lists now, by the branch each one is on, and whether the list could be read at all. One read serves
// both the branches the dispatches named and the line below them.
function checkoutsNow(read, unread) {
  if (!read.worktrees) return { trees: new Map(), listed: false };
  const found = read.worktrees();
  if (found === null) {
    unread.add('the worktree list');
    return { trees: new Map(), listed: false };
  }
  return { trees: new Map(found.filter((tree) => readableBranch(tree.branch)).map((tree) => [tree.branch, tree.cwd])), listed: true };
}

// Each dispatch of the window with what it left behind, worst first (STATES, then a dispatch no stop ended, then the
// longest quiet): `{ session, sessions, dispatches, worktrees, cut, unread }`.
//
// `read` holds the readers report-dispatch-reads.mjs supplies, each of which may answer null for a read that failed:
// `ledger(sessionId)` the session's pull request ledger rows, `branch({ branch, cwd, repo })` one branch's git facts,
// `changes(refs)` the forge's row per ref in one call, and `worktrees(sessionId)` the worktrees the session recorded
// creating. Without a reader the view still ranks what the log alone shows; `unread` names each kind of read that failed.
export function summarizeDispatches(rows, { sinceMs = 0, session = null, now = Date.now(), mainOnly = true, read = {} } = {}) {
  const found = dispatchRows(rows, { sinceMs, session, mainOnly });
  const dispatches = found.slice(0, MAX_DISPATCHES);
  const turns = turnsOf(rows);
  const endedAt = endTimes(rows, turns);
  const unread = new Set();
  const { trees, listed } = checkoutsNow(read, unread);
  const sessions = [...new Set(dispatches.map((row) => row.session_id))];
  const ledgers = new Map(sessions.map((id) => [id, read.ledger ? read.ledger(id) : []]));
  const runs = dispatches.map((row) => {
    const from = Date.parse(row.ts);
    const next = turns.get(agentKey(row))?.find((start) => start > from) ?? Infinity;
    return runOf(row, {
      ledger: ledgers.get(row.session_id) ?? [],
      ledgerUnread: ledgers.get(row.session_id) === null,
      stopped: endedAt(row),
      window: [from, next],
      now,
    });
  });
  const answers = changesOf(runs, read);
  const facts = branchFacts(runs, read, trees);
  const told = runs.map((run) => {
    const branches = run.branches.map((branch) => facts.get(`${branch.repo}\n${branch.branch}`));
    const changes = changesFor(run, answers);
    const { ledgerUnread, numbers, ...rest } = run;
    return { ...rest, state: stateOf({ ledgerUnread, branches, changes }), branches, changes };
  });
  told.sort((a, b) => STATES.indexOf(a.state) - STATES.indexOf(b.state) || Number(a.ended) - Number(b.ended) || b.quiet_ms - a.quiet_ms);
  if (sessions.some((id) => ledgers.get(id) === null)) unread.add('a pull request ledger');
  for (const run of told) {
    if (run.branches.some((branch) => branch.failed)) unread.add('git');
    if (run.changes.some((change) => change.unread)) unread.add('the forge');
  }
  const worktrees = loneWorktrees(told, { read, unread, trees, listed });
  return { session, sessions, dispatches: told, worktrees, cut: found.length - dispatches.length, unread: [...unread].sort() };
}

// The checkouts of this repository, as git lists them now, whose branch no dispatch above accounts for and which hold
// work nobody landed. The ledger records a branch only once something pushed it or a `gh pr` call named it, so an agent
// that created a worktree, committed, and stopped before its first push leaves no row of its own, and its work would
// otherwise be in no line of this view. Which dispatch a checkout belongs to is not knowable here — git's list holds no
// agent and no session — so they are listed under the dispatches, not among them.
// A branch whose work is all pushed is in no line: every repository has the checkouts of finished tasks. A branch git
// could not read keeps a line of its own, since a read that failed is no reading of a clean tree.
function loneWorktrees(runs, { read, unread, trees, listed }) {
  if (!listed) return [];
  const named = new Set(runs.flatMap((run) => run.branches.map((branch) => branch.branch)));
  const found = new Map();
  for (const [branch, cwd] of trees) {
    if (named.has(branch)) continue;
    const answer = read.branch ? read.branch({ branch, cwd }) ?? { ...UNREAD_BRANCH, failed: true } : UNREAD_BRANCH;
    found.set(branch, { branch, repo: null, cwd, ...answer });
  }
  const held = [...found.values()].filter((branch) => branch.unpushed > 0 || branch.dirty === true || branch.failed);
  if (held.some((branch) => branch.failed)) unread.add('git');
  // Worst first: a tree holding uncommitted work, then the most commits no remote has.
  held.sort((a, b) => Number(b.dirty === true) - Number(a.dirty === true) || (b.unpushed ?? 0) - (a.unpushed ?? 0));
  return held;
}

// A time from a row, in the one form this view reads it by: `Date.parse` takes some strings holding a newline, so the
// row's own text is never printed. `unknown` for a time that does not parse, and for a stop the host reported itself.
function stamp(text) {
  const at = Date.parse(text);
  return Number.isFinite(at) ? new Date(at).toISOString() : 'with its own report';
}

// `5h20m`, `20m`, or `0m`: how long a dispatch has been quiet, to the minute.
export function quietFor(ms) {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}m`;
}

// One branch's line: every fact the readers confirmed, then what they could not read. A read that failed never hides a
// confirmed one — a worktree whose status came back dirty says so even where the commit counts did not answer — and a
// confirmed fact never hides a failed read, since the reader acts on both.
function branchLine({ branch, repo, local, pushed, unpushed, dirty, behind, foreign, failed }) {
  const name = repo === null ? displayed(branch) : `${displayed(branch)} (${displayed(repo)})`;
  const parts = [];
  const commits = (count) => `${count} commit${count === 1 ? '' : 's'}`;
  if (local === false) parts.push(`gone from this checkout${pushed === true ? ', still on the remote' : ''}`);
  else if (unpushed !== null && pushed === false) parts.push(`never pushed, ${commits(unpushed)} of its own`);
  else if (unpushed !== null && unpushed > 0) parts.push(`${commits(unpushed)} the remote does not have`);
  else if (unpushed !== null) parts.push('pushed');
  else if (pushed === false) parts.push('never pushed');
  if (dirty === true) parts.push('uncommitted changes');
  if (Number.isFinite(behind) && behind > 0) parts.push(`${behind} behind the base branch`);
  if (foreign) parts.push('another repository, so its commits are not read here');
  else if (unpushed === null && local !== false) parts.push('commits not counted');
  if (failed) parts.push('git did not answer for the rest');
  return `${name}: ${parts.join(', ')}`;
}

// One pull request's line: its state, whether it is still a draft, and its checks.
function changeLine({ number, repo, branch, state, draft, checks, unread }) {
  const named = number === null ? `the pull request of ${displayed(branch ?? '')}` : `pull request ${number}`;
  if (unread) return `${named} (${displayed(repo)}): the forge did not answer`;
  const counts = checks === null ? '' : `, ${checks.passed} passed / ${checks.failed} failed / ${checks.pending} pending`;
  return `pull request ${number} (${displayed(repo)}): ${state ?? 'state unknown'}${draft ? ', draft' : ''}${counts}`;
}

// One dispatch: its agent and task, whether a stop row ended it and how long it has been quiet, then a line per branch
// and pull request. The quiet is on every line, ended or not: an agent whose report came an hour ago and whose commit
// is still in its worktree is as unlanded as one that never reported.
function runLines(run, place) {
  const task = run.description === null ? '' : ` "${displayed(run.description)}"`;
  const ended = run.ended ? `ended ${stamp(run.ended_at)}` : 'no stop row';
  const head = `  ${place}. ${displayed(run.agent_type ?? 'an agent')}${task} (${displayed(run.agent_id)}), dispatched ${stamp(run.at)}, ${ended}, quiet ${quietFor(run.quiet_ms)}: ${WORDS[run.state]}`;
  return [head, ...run.branches.map((branch) => `     ${branchLine(branch)}`), ...run.changes.map((change) => `     ${changeLine(change)}`)];
}

// The view's text: every dispatch that is not settled, worst first, then the settled ones counted, then the worktrees
// holding work that no dispatch of the list accounts for.
export function formatDispatches(summary, { file, since, notes = [] } = {}) {
  const { dispatches, sessions, session } = summary;
  const counted = `${sessions.length} session${sessions.length === 1 ? '' : 's'}`;
  const scope = session === null ? counted : `session ${displayed(session)}`;
  const lines = [`Dispatches, from ${displayed(file, PATH_CAP)}, since ${displayed(since)}: ${dispatches.length} in ${scope}`, ...notes];
  const open = dispatches.filter((run) => !settled(run));
  if (!dispatches.length) lines.push('No dispatch in the window: nothing to reconcile.');
  else if (!open.length) lines.push(`Every dispatch ended and left nothing hanging: ${dispatches.length}.`);
  else {
    lines.push(`Not settled, worst first: ${open.length}`);
    open.forEach((run, index) => lines.push(...runLines(run, index + 1)));
    const done = dispatches.length - open.length;
    if (done) lines.push(`Ended, with nothing left behind: ${done}`);
  }
  if (summary.worktrees.length) {
    const shown = summary.worktrees.slice(0, MAX_WORKTREES);
    const rest = summary.worktrees.length - shown.length;
    lines.push(`Worktrees holding work no dispatch above accounts for, from the branch each one is on: ${summary.worktrees.length}${rest ? `, the worst ${shown.length}` : ''}`);
    for (const branch of shown) lines.push(`     ${branchLine(branch)}`);
  }
  if (summary.cut) lines.push(`Partial: ${summary.cut} older dispatch${summary.cut === 1 ? '' : 'es'} in the window are not here; the newest ${MAX_DISPATCHES} are.`);
  if (summary.unread.length) lines.push(`Partial: ${summary.unread.join(' and ')} could not be read, so a dispatch may be missing an artifact here.`);
  return lines.join('\n');
}
