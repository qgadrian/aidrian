// The state folder as `aidrian session snapshot` (lib/session-snapshot.mjs) reads it: the three sections that read the
// state folder outside the session's own folder, lessons, audits, and progress. The module also holds origin's repository as the
// worktrees section reads it (originOf). The state folder's real path is resolved once, checked, and kept, and every
// read goes through that path, so a symlink at `state.dir` repointed after the check moves no read. A folder or file
// read below it is resolved again and must lie inside no checkout of the repository either: with a committed
// `state.dir` of ".." in a repository folder named `lessons`, `audits`, or `plans`, the state folder lies outside the checkout,
// but that folder below it is the checkout itself.

import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { listAudits } from './audits.mjs';
import { loadConfig } from './config.mjs';
import { remoteIdentity } from './forges/index.mjs';
import { checkoutHolding, foldCase, headText, isWithin, processUid, readOwnFile, resolvedPath, samePlace } from './fs.mjs';
import { runGit } from './git.mjs';
import { lessons, lessonStats, stateInbox } from './lesson-inbox.mjs';
import { outline, planFacts, planStatus, workspaceDecision } from './plan-file.mjs';
import { projectCheckouts, stateDir } from './project.mjs';
import { sessionFolder, stateHeld } from './session-folder.mjs';

// The git and gh calls a snapshot starts, its readers' too (killingGit), hold no lock: one past its limit is killed.
export const KILL = { killSignal: 'SIGKILL' };

// What the sections share: { project, config, state, checkouts, inside, loose, folder }. `state` is the state folder's
// real path (resolvedPath), or null when it cannot be named or resolved. `checkouts` are the project's and every checkout
// of its repository (projectCheckouts), null when git could not list them. `inside` says the state folder resolves inside
// one of them, or it or they cannot be resolved; `loose` says it, or a folder above it, fails stateHeld. `folder` is the
// session's folder, or null; a session that was given and has none, whether its id fails or its folder cannot be made,
// names the cached sections in `errors`: `worktrees`, `handoff` when the id fails or a transcript was given, and `prs`
// with `review`, its one source, when the id fails or the state folder is inside a checkout.
export function snapshotContext(project, { session, transcript, validId }, errors) {
  const config = loadConfig(project).config;
  let named = null;
  try {
    named = stateDir(project, { config, read: () => KILL });
  } catch {
    // Each section that needs the state folder fails on its own.
  }
  const state = named === null ? null : resolvedPath(named);
  const checkouts = projectCheckouts(project);
  const inside = state === null || checkouts === null || checkoutHolding(state, checkouts) !== undefined;
  const loose = state !== null && !stateHeld(state);
  const folder = validId && !inside ? sessionFolder(state, session, { checkouts }) : null;
  if (session !== null && folder === null) {
    const failed = [['prs', !validId || inside], ['review', !validId || inside], ['worktrees', true], ['handoff', !validId || transcript !== null], ['links', true]];
    for (const [name, failing] of failed) if (failing) errors.add(name);
  }
  return { project, config, state, checkouts, inside, loose, folder };
}

// `git remote get-url`'s exit status when the remote is not configured.
const NO_SUCH_REMOTE = 2;

// Origin's repository in the checkout `root`, as git fetches from it there: { repo, failed }. `repo` is remoteIdentity's
// `{ host, path }` of its first URL, after any `url.<base>.insteadOf` rewrite, with that checkout's own config, such as a
// worktree's or an `includeIf "onbranch:"` one; null with no origin, or one git reads as a folder. `failed` says git
// could not read it, which no origin is not. One `git remote get-url` with constant arguments; never throws.
export function originOf(root) {
  const read = runGit(['remote', 'get-url', 'origin'], root, KILL);
  if (read.status === 0) return { repo: remoteIdentity(read.stdout.trim()), failed: false };
  return { repo: null, failed: read.status !== NO_SUCH_REMOTE };
}

// The real path of the state folder of `ctx`, as snapshotContext resolved and checked it, when it lies outside every
// checkout and it and every folder above pass stateHeld; else throws.
export const ownState = (ctx) => {
  if (ctx.inside || ctx.loose) throw new Error('not the user`s own');
  return ctx.state;
};

// The real path of `file`, below the state folder of `ctx` (ownState), when it resolves inside no checkout; else throws.
export function ownPath(ctx, file) {
  const real = resolvedPath(file);
  if (real === null || checkoutHolding(real, ctx.checkouts) !== undefined) throw new Error('inside a checkout');
  return real;
}

// { open, byTier }: the open lessons of the project's own inbox, by tier.
export function lessonsSection(ctx) {
  const { count, tiers } = lessonStats(lessons(ownPath(ctx, stateInbox(ownState(ctx))))).open;
  return { open: count, byTier: tiers };
}

// { untriaged }: the audit findings no triage decided yet, over every live report in the state folder's audits folder.
export function auditsSection(ctx) {
  const reports = listAudits(ownPath(ctx, path.join(ownState(ctx), 'audits')));
  return { untriaged: reports.reduce((sum, each) => sum + Math.max(each.untriaged, 0), 0) };
}

// The plans folder's scan, as the progress section reads it: how much of a candidate's head is read, how many entries
// are read at all, and the most of the resolved plan itself. 4 KiB because a plan's frontmatter block ends within its
// first lines, so no whole plan is read to resolve one; 512 entries because a scan that had to stop early would answer
// "no plan" from a read that never finished, and the largest real plans folder holds about 130.
export const PLANS_SCAN = Object.freeze({ head: 4 * 1024, entries: 512, cap: 1024 * 1024 });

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
  return { path: deepest.each.path, branch: typeof deepest.each.branch === 'string' ? deepest.each.branch : null };
}

// The checkout a plan is resolved against, as sessionCheckout gives it. `list` is the thunk the worktrees section
// shares, so no git call is added and a list read once is read once. A list that could not be read leaves the folder
// git itself named for this one, which names the checkout by path, which is the whole identifier: a plan's
// `worktree_path` names a folder, and no read of that list is needed to compare it. Such a checkout carries no branch,
// so no plan is refused for one.
export function planCheckout(cwd, top, list) {
  try {
    return sessionCheckout(cwd, list(), top);
  } catch {
    return sessionCheckout(cwd, [], top);
  }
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

// { plan, phase, slices }: the one local plan that resolves to this session's checkout, `checkout` as planCheckout
// gives it, by its file name, the phase word its own fields give (phaseOf), and how its slices are marked
// (sliceCounts), which counts the slices *marked* complete, since what a slice holds is what its caller declared and no
// gate checks it.
// Null when no plan resolves: `plans/` is absent or empty, no plan's `workspace_decision` names this checkout, or no
// checkout holds the folder at all. That is unsupported, not failed, so nothing is named in `errors`: most sessions
// have no plan, a readable plan that names another checkout has answered the question, a plan written in the
// `current_branch` or `new_branch` mode carries no `worktree_path`, so it names no checkout at all, and one whose
// `branch_name` is not the branch this checkout is on is another task's.
// `errors` gets the section's name where a read failed instead, and the section keeps what it could read: an entry that
// is no regular file this user owns or whose frontmatter block the readers refuse, two or more plans still matching once
// the `complete` ones are dropped, a selected plan whose own whole text no longer names this checkout or whose own
// `complete` crossed between the two reads where that status selected it — both the file replaced between those reads —
// a `plans/` that cannot be listed or that holds more entries than one scan reads, and a state folder inside a checkout
// or not the user's own (ownState and ownPath, which throw).
// It starts no process: `checkout` is what planCheckout resolved from the worktree list the worktrees section already
// read and the folder git named for this one when the project was opened.
export function progressSection(ctx, checkout, errors) {
  if (checkout === null) return null;
  const dir = ownPath(ctx, path.join(ownState(ctx), 'plans'));
  const { matched, unread } = matchingPlans(dir, checkout);
  if (unread) errors.add('progress');
  // Of two or more matching plans the `complete` ones are finished, so a live plan of the same checkout is the
  // session's. Two still left is the reader not knowing which plan is in force, which it says rather than counting the
  // wrong one's slices; never a tie-break by modification time, which records when any session last marked a slice.
  const live = matched.length > 1 ? matched.filter(({ status }) => status !== 'complete') : matched;
  if (live.length > 1) errors.add('progress');
  if (live.length !== 1) return null;
  const [{ name, status }] = live;
  const read = readOwnFile(path.join(dir, name), { cap: PLANS_SCAN.cap });
  const facts = read === null ? null : factsOf(read.text);
  // The phase and the counts both come from these bytes, and the match is checked against them again: a plan the scan
  // selected from its head and a session replaced in the moment between the two reads — `aidrian plan` writes a plan by
  // replacing the file — would otherwise give a phase from the revision that matched beside counts from the one that
  // followed. A revalidation that fails is a read that could not finish, so the section keeps the name alone and says so.
  // Where two or more plans matched, this one was selected by its own `complete`, so the same holds for that status: one
  // that crossed the boundary between the reads was selected by a status it no longer carries, and dropping the finished
  // ones would now leave none live at all, so neither plan may be counted.
  const reselected = matched.length > 1 && facts !== null && (facts.status === 'complete') !== (status === 'complete');
  if (facts === null || reselected || !namesCheckout(facts, checkout)) {
    errors.add('progress');
    return { plan: name, phase: null, slices: null };
  }
  return { plan: name, phase: phaseOf(facts.status, facts.counts), slices: facts.counts };
}

// What the plan `text` holds, or null when the parser refuses it: a plan `aidrian plan` would refuse to mark is a plan
// the section refuses to count, from the same code. One parse gives the path, the branch, the status, and the counts
// together.
function factsOf(text) {
  try {
    return planFacts(text);
  } catch {
    return null;
  }
}

// The plans of `dir` whose `workspace_decision` names `checkout`, as [{ name, status }] in name order, with `unread`,
// whether an entry that could be one could not be read. A folder that is not there holds no plan and is no failure; one
// that cannot be listed, or that holds more `.md` entries than one scan reads, throws, so the section is null with its
// name in `errors`. Each candidate is read head-first, no-follow, non-blocking, and own-uid (headText), never whole:
// that is what keeps a folder of 131 plans and 6.4 MB from becoming a per-minute read.
function matchingPlans(dir, checkout) {
  if (!existsSync(dir)) return { matched: [], unread: false };
  const names = readdirSync(dir).filter((name) => name.endsWith('.md')).sort();
  if (names.length > PLANS_SCAN.entries) throw new Error(`${names.length} plans is more than one scan reads`);
  const uid = processUid() ?? undefined;
  const matched = [];
  let unread = false;
  for (const name of names) {
    const head = planHead(path.join(dir, name), uid);
    if (head === UNREAD) unread = true;
    else if (head !== null && namesCheckout(head, checkout)) matched.push({ name, status: head.status });
  }
  return { matched, unread };
}

// What a candidate's head says: UNREAD when the read or the frontmatter block failed, which the caller reports rather
// than reading as "not this session's", since such a file could be this session's plan.
const UNREAD = Symbol('unread');

// { worktreePath, branchName, status } of the frontmatter in the head of `file`; null when the file is no plan of this
// shape. Two parses of the head, as before the branch was read: one block reader gives both of its keys.
function planHead(file, uid) {
  const head = headText(file, PLANS_SCAN.head, uid);
  // No regular file this user owns: a folder, a symlink, a FIFO, or another user's file.
  if (head === null) return UNREAD;
  const plan = outline(head);
  // A head with no frontmatter block either opens none, so the file carries no `workspace_decision` and is no plan of
  // this shape, which real folders hold and is no failed read, or opens one the 4 KiB read cut the close off, which is
  // a read that could not finish. `outline`'s own test for a block draws the line.
  if (plan.front === null) return plan.texts[0].trimEnd() === '---' ? UNREAD : null;
  try {
    return { ...workspaceDecision(head), status: planStatus(head) };
  } catch {
    return UNREAD;
  }
}

// Whether the plan `plan`, as a head or a whole text was read, names the checkout `checkout`, { path, branch }.
// The path is the one identifier a plan is *found* by: a plan names a folder, and this folder is the one the session is
// in, so a plan whose `worktree_path` names another folder, or no folder at all, is no plan of this session whatever
// branch it carries. A branch never says which checkout of it a session is in, so none ever earns a match: a plan
// carrying this checkout's branch and no path resolves to nothing.
// `branch_name` only ever takes a match away (otherBranch): a worktree switched to another task's branch, or recreated
// at the same path for another task, leaves a plan whose path still names this folder, and counting it would show a
// stale plan's progress as this session's. Where either side carries no branch — a detached checkout, a checkout git's
// own folder named, a plan with no `branch_name` — the path's verdict stands alone.
// The path names this checkout where it is a spelling of the path git lists (samePlace): git lists a worktree by its
// resolved path, while a plan carries the spelling its planner was given — `git.worktrees.dir` may point through a
// symlink, and `aidrian worktree new --plan` prints the configured spelling for the plan to record — so two spellings
// of one checkout are one checkout, and a spelling that reaches another folder, or that no folder answers for, is
// another checkout. A relative `worktree_path`, such as the prose real plans hold, is no path to compare, and a key
// that is absent, empty, or one the readers refuse is null: the `current_branch` and `new_branch` modes carry no
// `worktree_path` at all, so such a plan names no checkout and resolves to no session.
const namesCheckout = (plan, checkout) => plan.worktreePath !== null && path.isAbsolute(plan.worktreePath)
  && samePlace(plan.worktreePath, checkout.path) && !otherBranch(plan.branchName, checkout.branch);

// Whether the plan and the checkout name different branches, each of them naming one.
const otherBranch = (named, branch) => typeof named === 'string' && typeof branch === 'string' && named !== branch;

// How far the plan stands, from its own fields alone and never from `prs`, so a null or stale `prs` cannot make it
// wrong: the first row of the ladder that holds (docs/handoff.md#plan-progress). `in review` is the window where every
// slice is marked complete and the plan itself is not, so review and merge are what is left; `done` comes only from the
// frontmatter status, which `aidrian plan set --plan complete` writes once every slice is complete. Null where none
// holds: a plan with no slice whose own status names none of the first three rows, and one whose slices carry words no
// command writes, which count in `other`.
function phaseOf(status, { total, complete, inProgress, blocked, pending }) {
  if (status === 'complete') return 'done';
  if (status === 'blocked' || blocked > 0) return 'blocked';
  if (status === 'open-questions') return 'planning';
  if (total > 0 && complete === total) return 'in review';
  if (inProgress > 0 || complete > 0) return 'implementing';
  if (total > 0 && pending === total) return 'not started';
  return null;
}
