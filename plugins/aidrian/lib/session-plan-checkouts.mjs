// Which checkouts the `progress` section of `aidrian session snapshot` may find a plan by
// (docs/handoff.md#plan-progress): the checkout the session runs in, and the worktrees the session's own ledger says it
// created. Display data only: no hook, gate, skill, or agent decides anything from it.
//
// It starts no process. The worktree list is the one thunk the `worktrees` section reads, `top` is the folder git
// reported for this folder when the project was opened, and the ledger rows come from the same memoized rowReader the
// `links` section reads (lib/session-links.mjs), so a group costs no read of its own. No filesystem call is made on a
// row's value: a row names a worktree only by being the very path git listed. This file names no host, forge, or tracker.

import { foldCase, isWithin, resolvedPath } from './fs.mjs';
import { linkGroups, listedRows } from './session-links.mjs';
import { markedGroups } from './session-plan-marks.mjs';

// The checkout the folder `cwd` is in, as { path, branch }, or null when no checkout holds it. `path` is the worktree-list
// entry whose resolved path holds the resolved folder `cwd` innermost, prunable entries skipped, or the checkout `top`
// names (ownCheckout) wherever that one lies deeper.
// Innermost, not first: a task worktree under `.worktrees/` lies inside the main checkout, so both hold `cwd`, and
// checkoutHolding (lib/fs.mjs) answers with the first of the list, which listWorktrees makes the main checkout. The
// entry is the longest resolved path among the holders, and two distinct paths are both holders and both longest only
// where the case fold below makes them, as sibling worktrees named `Task` and `task` on a case-sensitive volume are,
// where the reduce keeps the first of the list. Deeper still than every holder is the checkout git itself reported for
// `cwd`: a list read in another repository can hold an entry that *encloses* this folder while naming no checkout of
// it, as a linked worktree whose git metadata is its own, under the folder that supplied the list, and taking the
// enclosing entry would resolve another checkout's plan in place of this session's. Both folders hold `cwd`, so one
// lies inside the other, that same fold aside, and the longer path is the inner one. Where git named that holder's own
// folder, one above it, or a folded spelling of either, the entry decides. The path is given as git lists it, since a
// plan's `worktree_path` is compared with it (samePlace).
// `top` is the top folder git reported for `cwd` itself, which the project was opened with (project.top), so asking it
// adds no git call. `branch` is the branch the list carries for the entry that decided, which costs nothing to read;
// null where that entry is on none, as a detached HEAD, and where git's own folder decided, which names a folder and no
// branch. No plan is ever resolved by a branch: it is read only to refuse one (namesCheckout).
export function sessionCheckout(cwd, list, top = null) {
  const real = resolvedPath(cwd);
  if (real === null) return null;
  const holders = list.filter((each) => each.prunable !== true).map((each) => ({ each, root: resolvedPath(each.path) }))
    .filter(({ root }) => root !== null && isWithin(foldCase(root), foldCase(real)));
  const deepest = holders.reduce((deep, each) => (deep === null || each.root.length > deep.root.length ? each : deep), null);
  const own = ownCheckout(real, top);
  if (own !== null && (deepest === null || own.root.length > deepest.root.length)) return { path: own.path, branch: null };
  if (deepest === null) return null;
  return { path: deepest.each.path, branch: branchOf(deepest.each) };
}

// The folder git itself reported as the top of `real`, as { path, root }: `path` as git spelled it, which a plan's
// `worktree_path` can name, and `root` resolved, which its caller compares with a list entry's. Null when that folder
// does not hold `real`. Several layouts need it, and in each the list names no checkout of `real`, or only a folder
// above it, so a plan of this session would otherwise vanish with nothing said: with `git init --separate-git-dir`,
// `git worktree list` gives the repository's metadata directory in place of the main checkout; from a linked worktree
// of such a repository the list is read from that directory's parent, which describes another repository, holds the
// worktree without naming it, or is no repository at all; and for a project run's attempt clone mainRoot sends it to
// the run's source repository, which names no folder of the clone. In every one of them the folder git named for this
// one still names this checkout by path.
function ownCheckout(real, top) {
  const root = typeof top === 'string' ? resolvedPath(top) : null;
  return root !== null && isWithin(foldCase(root), foldCase(real)) ? { path: top, root } : null;
}

// The branch a worktree-list entry carries, or null where it is on none, as a detached HEAD during a rebase.
const branchOf = (entry) => (typeof entry.branch === 'string' ? entry.branch : null);

// The candidate groups the `progress` section tries, in order, each a list of checkouts { path, branch }:
// 1. the checkout the session runs in, as sessionCheckout gives it;
// 2. each worktree the session's **own** `links.jsonl` rows say it created and git still lists;
// 3. each earlier session's rows in turn, nearest first, as rowReader hands them down — the order `linksOf` gives
//    `links.source`;
// 4. the plans the session's own `plans.jsonl` and those of `members`, its family's sessions, name, and 5.. each
//    earlier session's handed-down marks, nearest first (lib/session-plan-marks.mjs markedGroups): a `{ marked, listed }`
//    group, which names plans by file name rather than checkouts, so a plan the session marked is its plan wherever its
//    path or branch points.
// A generator, so a group is built only while no earlier one has decided: the first group with any match decides, a
// refusal included, and the groups after it are never read. So the checkout wins — it is where the session's edits land
// and its guards apply, while a created worktree may be one of several it handed to subagents — and every session that
// resolves a plan today resolves the same plan, from the same reads, after this change.
// Group 2 exists because an **orchestrating** session writes the plan, creates its worktree, marks its slices and
// dispatches the work from the main checkout, where no plan names its folder, while the slice implementer that the
// shipped rule does resolve for is a dispatched subagent with no status line at all.
// `list` is the worktree-list thunk the `worktrees` section shares; one that cannot be read leaves group 1 the folder
// git named for this one, as before, and the link groups no candidate at all, since no row can be confirmed against a
// list that is not there. `rows` is the session's rowReader, null without a session, which leaves group 1 alone and the
// behaviour today's. With `refused`, a session was given and its folder could not be had, so `rows` is null for a read
// that failed rather than for no session: once group 1 decides nothing, one marked group whose record cannot be read
// follows, which names `progress` in `errors` where the scan holds a plan, as the session's own unreadable
// `plans.jsonl` does. A `links.jsonl` of the session's own that cannot be read names `progress` in `errors` and ends the
// walk before the marked groups: once the file is a source of the answer, a failure to read it is one the section says.
// **A links-derived candidate takes its path from the row's `cwd` and its branch from the list entry of that path,
// never from the row's own `branch`.** The row's branch is the one the worktree was created with, so trusting it would
// let a worktree since switched to another task's branch match the plan it was made for; the entry carries the branch
// the worktree is on now, which is what `namesCheckout` must refuse a stale plan by. The row says one thing alone:
// this session created this folder.
// **And a row whose branch the folder is no longer on is no candidate at all** (createdCheckouts): the two branches
// together are the whole of what the row and the list say about that folder, and where they disagree the folder was
// switched or cleaned up and recreated for another task. Dropping the plan the row was made for is not enough there:
// the folder's *new* task may have a plan of its own, naming this very path, and following the live branch to it would
// show another task's progress as this session's — the one thing the whole candidate walk exists to prevent.
export function* planCheckouts(cwd, top, list, rows, errors, members = [], refused = false) {
  const worktrees = () => {
    try {
      return list();
    } catch {
      return [];
    }
  };
  const here = sessionCheckout(cwd, worktrees(), top);
  yield here === null ? [] : [here];
  if (rows === null) {
    if (refused) yield { marked: () => null, listed: () => [] };
    return;
  }
  try {
    for (const { group } of linkGroups(rows)) yield createdCheckouts(group, worktrees);
  } catch {
    errors.add('progress');
    return;
  }
  yield* markedGroups(rows, () => listedCheckouts(worktrees()), { members, errors });
}

// The checkouts of the worktree list `list` that git does not mark prunable, each { path, branch } as git lists it.
const listedCheckouts = (list) => list.filter((each) => each.prunable !== true).map((each) => ({ path: each.path, branch: branchOf(each) }));

// The checkouts the worktree rows of `group` name: the path of the list entry each row's `cwd` is, string for string,
// and that entry's own branch (listedRows), newest row first, less those the session no longer owns (switchedAway).
const createdCheckouts = (group, worktrees) => listedRows(group, worktrees)
  .filter(({ row, entry }) => !switchedAway(row.branch, branchOf(entry)))
  .map(({ entry }) => ({ path: entry.path, branch: branchOf(entry) }));

// Whether the folder a row claims has moved on from the task that row created it for: the row records the branch the
// worktree was created with and the list carries the branch it is on now, and each names one, and they differ. Written
// symmetrically, as the plan's own comparator is (otherBranch in lib/session-snapshot-state.mjs), though only the
// entry's side is ever missing in practice: a row carries a ref name by its own shape (isWorktreeRow), while a worktree
// can sit on no branch, as a detached HEAD mid-rebase. Nothing says such a folder changed task, so the claim stands
// and `namesCheckout` decides on the path and the plan's own `branch_name` alone.
const switchedAway = (created, now) => typeof created === 'string' && typeof now === 'string' && created !== now;
