// The words `aidrian report dispatches` prints: the one place a row's text, a branch's facts and a pull request's state
// become lines a person reads. lib/report-dispatches.mjs holds the join those lines are made of, and this module
// decides nothing: every fact it prints was settled there.
// Every text from a row passes `displayed`, because a description, an agent type and an id are written by a model or a
// host; a time passes `stamp`, because `Date.parse` takes some strings holding a newline.

import { HIDDEN } from './hidden-text.mjs';
import { LOOSE, MAX_DISPATCHES, MAX_WORKTREES, settled } from './report-dispatches.mjs';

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

// The longest text from a row this view prints, in code points, and what it keeps: a description, an agent type and an
// id are written by a model or a host and shown to a reader as they are, so a control character or a newline in one
// could forge a row of this report (`displayText` in lib/session-snapshot.mjs keeps the same promise for the snapshot).
const DISPLAY_CAP = 120;
// A path is longer than a name and is printed whole, as the snapshot's own path cap allows (DISPLAY_CAPS.path).
const PATH_CAP = 1024;
export const displayed = (text, cap = DISPLAY_CAP) => [...String(text).replace(HIDDEN, '')].slice(0, cap).join('');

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
  else if (pushed === false && unpushed) parts.push(`never pushed, ${commits(unpushed)} of its own`);
  else if (pushed === false && unpushed !== null) parts.push('never pushed, nothing of its own');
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
  if (summary.detached) lines.push(`Partial: ${summary.detached} checkout${summary.detached === 1 ? ' is' : 's are'} on no branch, whose work this view does not read.`);
  if (summary.cut) lines.push(`Partial: ${summary.cut} older dispatch${summary.cut === 1 ? '' : 'es'} in the window are not here; the newest ${MAX_DISPATCHES} are.`);
  if (summary.unread.length) lines.push(`Partial: ${summary.unread.join(' and ')} could not be read, so a dispatch may be missing an artifact here.`);
  return lines.join('\n');
}
