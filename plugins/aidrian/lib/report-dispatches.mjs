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
import { hasHidden } from './hidden-text.mjs';

// What a dispatch's artifacts say about it, worst first. `unpushed` is work one worktree alone holds; `unknown` is a
// dispatch an artifact of which could not be read; `draft` is work pushed and reviewed that nobody marked ready;
// `none` is a dispatch with no branch and no pull request in the ledger; `pushed` is anything else.
// Whether a stop row ended the dispatch is a field of its own, not a state: an agent that reported and left a commit
// behind is the same stranded work as one that never reported, which is why the two are read apart.
export const STATES = Object.freeze(['unpushed', 'unknown', 'draft', 'none', 'pushed']);

// The states that are a loose end whoever reported: the reader acts on these even where the dispatch ended.
export const LOOSE = Object.freeze(['unpushed', 'unknown', 'draft']);

// The most dispatches one view reconciles, newest first: each one costs a git call or four, and a window wide enough to
// hold hundreds is a window nobody is reconciling a turn's work against. The view says when the cap cut the list.
export const MAX_DISPATCHES = 64;

// The most worktrees the line below the list names, worst first: a repository worked in for a while holds the
// checkouts of many finished tasks, and the ones a reader acts on are the ones holding the most.
export const MAX_WORKTREES = 10;

// A branch no reader answered for: nothing is known, so no state reads it as pushed.
const UNREAD_BRANCH = Object.freeze({ local: null, pushed: null, unpushed: null, dirty: null, behind: null, worktree: null, foreign: false, failed: false });

// Whether the host reported the call itself as finished, so its result reached the dispatcher with no stop row of its
// own: Claude Code's `completed` status, and any call the host gave a wall time for. A background dispatch has neither.
const reportedDone = (row) => row.status === 'completed' || Number.isFinite(row.duration_ms);

// A branch name this view may pass to git: the ledger's own check (lib/session-prs.mjs), repeated where the name leaves
// this module for a command.
export const readableBranch = (branch) => typeof branch === 'string' && isRefName(branch) && !hasHidden(branch);

// What a branch lookup is keyed by: its repository, its name, and the rank the asking row's kind gives it. The rank is
// part of the question the forge is asked — an `open` lookup takes an open pull request first and an `own` one the
// token user's own — so two turns that ask differently about one branch keep their own answers, in the same call.
const branchKey = (branch) => `${branch.repo}\n${branch.branch}\n${branch.rank}`;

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

// When each dispatch ended, or null when no stop of its agent was its own.
//
// **A count of rows, and bounds that can only withhold a stop.** A dispatch takes the stop of its own place among its
// agent's dispatch rows: the oldest dispatch takes the oldest stop, the next the next, and a dispatch past the last
// stop has none. So an agent with fewer stops the hook did not
// [send it back](docs/hooks.md#send-back-causes) at than dispatch rows has at least that many turns no stop ended —
// what a dispatcher is waiting on is among them. Which turns they are is not fixed: a stop at or before a background
// turn's own launch is passed over and given to no turn, so a newer turn can hold its own stop while an older one reads
// as open. A host writes a foreground call's `dispatch` row once the call is over, so its own stop is older than the
// row by design and no time here is read against it; how many rows there are is a fact no lateness changes.
//
// An agent resumed by a message writes a `stop` row and no `dispatch` row ([`resumed`](docs/dispatch-log.md)), so an
// agent can hold more stops than dispatches, and the count alone hands that extra stop to the agent's next dispatch —
// which then reads as ended at a time before it was dispatched. A **background** row is the one row a host writes at
// the launch, so a stop stamped before that row's own `ts` ended a turn that was over before this one began: the walk
// passes over it and the turn takes the next stop that could be its own, so a resumed turn that really has ended keeps
// its own stop rather than losing it with the message turn's.
//
// Every stop a background row is given is therefore inside its own window, and the three regions differ: a stop **at or
// before** its launch is passed over and belongs to no turn at all; one **after** the launch and before the next row's
// time is the turn's own; one **at or beyond** that time is left where it is, for the next turn to take. A tie falls to
// neither turn, being as much the one ending as the one starting. So a row the hook wrote late enough for its own stop
// to precede it reads as a dispatch still open rather than taking a stop that is not its own — the side a dispatcher
// reads as "still working" and acts on by asking, not by counting it done.
//
// The upper bound is the next row's own time, which is that turn's launch for a background row and the end of its call
// for a foreground one: where a foreground resume follows, a background row whose own stop was passed over can still
// take that call's stop, which `ended_at` then names for the wrong turn while both turns really did end
// (docs/dispatch-log.md).
//
// A row's place is its own, by identity among the rows this view was given, so two turns dispatched in the same
// millisecond stay two turns.
function endTimes(rows) {
  const stops = new Map();
  const turns = new Map();
  for (const row of rows) {
    const at = Date.parse(row.ts);
    if (typeof row.agent_id !== 'string' || !Number.isFinite(at)) continue;
    if (row.event === 'stop' && row.sent_back !== true) stops.set(agentKey(row), [...(stops.get(agentKey(row)) ?? []), at]);
    if (row.event === 'dispatch') turns.set(agentKey(row), [...(turns.get(agentKey(row)) ?? []), { at, row }]);
  }
  for (const [key, times] of stops) stops.set(key, times.sort((a, b) => a - b));
  const ended = new Map();
  for (const [key, placed] of turns) {
    const times = stops.get(key) ?? [];
    const sorted = placed.sort((a, b) => a.at - b.at);
    let next = 0;
    sorted.forEach((turn, index) => {
      if (turn.row.background !== true) {
        ended.set(turn.row, next < times.length ? times[next++] : null);
        return;
      }
      // A background row's `ts` is its launch, so a stop at or before it ended a turn that was already over: the walk
      // passes over it, which is the one place a stop is given to no turn. One agent runs one turn at a time, so a stop
      // at or beyond the next row's time is left for that turn, and this one takes none rather than the next turn's.
      while (next < times.length && times[next] <= turn.at) next += 1;
      const until = sorted[index + 1]?.at ?? Infinity;
      const own = next < times.length && times[next] < until;
      ended.set(turn.row, own ? times[next++] : null);
    });
  }
  return (row) => ended.get(row) ?? null;
}

// What `agentId` recorded in `ledger`: `{ branches, numbers }`, each keyed by its repository and the artifact
// together, since a number is a repository's own and two repositories hold branches of one name. A branch comes with
// the folder of its newest row and with the `rank` that row's kind gives a forge lookup, as the snapshot's own refs
// carry it (lib/session-prs.mjs sessionRefs); a branch an older row ranked differently keeps that lookup too, so a
// push and a later `gh pr` call of one branch both ask the forge their own question. A branch git would refuse is in
// neither, as the ledger's own readers leave it out.
const RANKS = Object.freeze({ created: 'own', pushed: 'own', touched: 'open' });
function artifactsOf(ledger, agentId) {
  const branches = new Map();
  const numbers = new Map();
  const keep = (held, at) => held === undefined || held.at <= at;
  for (const row of ledger) {
    const at = Date.parse(row?.at);
    if (row?.agentId !== agentId || !Number.isFinite(at)) continue;
    const place = { at, host: row.host, path: row.path, repo: repoOf(row) };
    const rank = RANKS[row.kind] ?? 'own';
    if (readableBranch(row.branch) && keep(branches.get(`${place.repo}\n${row.branch}\n${rank}`), at)) {
      branches.set(`${place.repo}\n${row.branch}\n${rank}`, { ...place, branch: row.branch, cwd: typeof row.cwd === 'string' ? row.cwd : null, rank });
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
    for (const branch of branches) refs.set(branchKey(branch), { host: branch.host, path: branch.path, number: null, branch: branch.branch, rank: branch.rank, repo: branch.repo });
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
  for (const key of [...numbers.map((number) => `${number.repo}#${number.number}`), ...branches.map(branchKey)]) {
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
function runOf(row, { ledger, ledgerUnread, stopped, now }) {
  const { branches, numbers } = artifactsOf(ledger, row.agent_id);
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
// `trees` is the checkout git lists for a branch now, by branch name, and it is the only folder whose state is read:
// a ledger row's folder is where that push ran, which a worktree removed, moved or switched to another task no longer
// is, and reading a status there would show another branch's work as this one's. A branch git lists no checkout for is
// a branch nobody is working in, whose commits are still read from its refs.
function branchFacts(runs, read, { trees, listed }) {
  const facts = new Map();
  for (const { branches } of runs) {
    for (const branch of branches) {
      const key = `${branch.repo}\n${branch.branch}`;
      if (facts.has(key)) continue;
      const cwd = trees.get(branch.branch) ?? null;
      const answer = read.branch ? read.branch({ ...branch, cwd }) ?? { ...UNREAD_BRANCH, failed: true } : UNREAD_BRANCH;
      // With no list to read, a `cwd` of null is not "no checkout": nothing says whether a checkout of this branch
      // holds uncommitted work, so the facts are short a read rather than complete.
      const unlisted = read.worktrees && !listed;
      facts.set(key, { branch: branch.branch, repo: branch.repo, cwd, ...answer, failed: answer.failed || Boolean(unlisted) });
    }
  }
  return facts;
}

// The checkouts git lists now, by the branch each one is on, and whether the list could be read at all. One read serves
// both the branches the dispatches named and the line below them.
function checkoutsNow(read, unread) {
  if (!read.worktrees) return { trees: new Map(), listed: false, detached: 0 };
  const found = read.worktrees();
  if (found === null) {
    unread.add('the worktree list');
    return { trees: new Map(), listed: false, detached: 0 };
  }
  // A checkout on no branch holds commits under no name this view compares, so it is read nowhere; the report counts
  // them rather than leaving the gap unsaid. It is git's own answer that counts, `branch: null`, never a name this
  // view's own check left out, which is a checkout on a branch all the same.
  const named = found.filter((tree) => readableBranch(tree.branch));
  return { trees: new Map(named.map((tree) => [tree.branch, tree.cwd])), listed: true, detached: found.filter((tree) => tree.branch === null).length };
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
  const endedAt = endTimes(rows);
  const unread = new Set();
  const { trees, listed, detached } = checkoutsNow(read, unread);
  const sessions = [...new Set(dispatches.map((row) => row.session_id))];
  const ledgers = new Map(sessions.map((id) => [id, read.ledger ? read.ledger(id) : []]));
  const runs = dispatches.map((row) => runOf(row, {
    ledger: ledgers.get(row.session_id) ?? [],
    ledgerUnread: ledgers.get(row.session_id) === null,
    stopped: endedAt(row),
    now,
  }));
  const answers = changesOf(runs, read);
  const facts = branchFacts(runs, read, { trees, listed });
  const told = runs.map((run) => {
    // One line per branch, whatever the ranks its rows asked the forge for: the git facts of a branch are the branch's.
    const branches = [...new Set(run.branches.map((branch) => facts.get(`${branch.repo}\n${branch.branch}`)))];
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
  return { session, sessions, dispatches: told, worktrees, detached, cut: found.length - dispatches.length, unread: [...unread].sort() };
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
