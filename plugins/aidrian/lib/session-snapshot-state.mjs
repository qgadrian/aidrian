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
import { checkoutHolding, foldCase, headText, isDirectory, isWithin, processUid, readOwnFile, resolvedPath } from './fs.mjs';
import { holdsCheckout, runGit } from './git.mjs';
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
// when the id fails or the state folder is inside a checkout.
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
    const failed = [['prs', !validId || inside], ['worktrees', true], ['handoff', !validId || transcript !== null], ['links', true]];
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

// The worktree-list entry whose resolved path holds the resolved folder `cwd` innermost, prunable entries skipped, as
// { path, branch }; with none, the checkout `top` names (ownCheckout); null when neither holds `cwd`. Innermost, not
// first: a task worktree under `.worktrees/` lies inside the main checkout, so both hold `cwd`, and checkoutHolding
// (lib/fs.mjs) answers with the first of the list, which listWorktrees makes the main checkout. The entry is the
// longest resolved path among the holders, and two distinct paths cannot both hold `cwd` and both be the longest, so
// there is no tie. Its `path` is given as git lists it, since a plan's `worktree_path` is compared with it (samePlace).
// `top` is the top folder git reported for `cwd` itself, which the project was opened with (project.top), so asking it
// adds no git call; `listedFrom` is the folder the list was read from, which decides whether its main entry can carry
// this folder's branch (ownCheckout).
export function sessionCheckout(cwd, list, top = null, listedFrom = null) {
  const real = resolvedPath(cwd);
  if (real === null) return null;
  const holders = list.filter((each) => each.prunable !== true).map((each) => ({ each, root: resolvedPath(each.path) }))
    .filter(({ root }) => root !== null && isWithin(foldCase(root), foldCase(real)));
  if (holders.length === 0) return ownCheckout(real, top, list, listedFrom);
  const innermost = holders.reduce((deepest, each) => (each.root.length > deepest.root.length ? each : deepest));
  return { path: innermost.each.path, branch: innermost.each.branch };
}

// The checkout a plan is resolved against, as sessionCheckout gives it with `listed`: whether the worktree list could be
// read at all. `list` and `listedFrom` are the thunks the worktrees section shares, so no git call is added and a list
// read once is read once. A list that could not be read leaves the folder git itself named for this one, which names
// the checkout by path on its own, so a plan whose `worktree_path` names it is still counted; the branch is what only
// that list could give, so a plan naming one alone is a read the section could not finish, which it says rather than
// answering "no plan" from a list it never read.
export function planCheckout(cwd, top, list, listedFrom) {
  try {
    const checkout = sessionCheckout(cwd, list(), top, listedFrom());
    return checkout && { ...checkout, listed: true };
  } catch {
    const checkout = sessionCheckout(cwd, [], top);
    return checkout && { ...checkout, listed: false };
  }
}

// The checkout of `real` when no entry of the list names it: the folder git itself reported as the top of this one,
// with the branch only the list can give, or null when that folder does not hold `real` either. Several layouts get
// here, and in each the list names no checkout of `real`, so a plan of this session would otherwise vanish with nothing
// said. With `git init --separate-git-dir`, `git worktree list` gives the repository's metadata directory in place of
// the main checkout, so no entry names the checkout at all, and that entry carries its branch (metadataBranch) — but
// only where the list was read from this very checkout (`listedFrom`), which is where that metadata directory is this
// repository's own. Read anywhere else the list describes another repository, whose own metadata directory carries
// another task's branch: from a linked worktree of such a repository it is read from the metadata directory's parent,
// and for a project run's attempt clone mainRoot sends it to the run's source repository, which names no folder of the
// clone. So no branch is borrowed from it, and a plan's `worktree_path` alone names such a checkout; its branch would
// need a read of HEAD this section does not make, since it starts no process of its own.
function ownCheckout(real, top, list, listedFrom) {
  const root = typeof top === 'string' ? resolvedPath(top) : null;
  if (root === null || !isWithin(foldCase(root), foldCase(real))) return null;
  return { path: top, branch: samePlace(listedFrom, top) ? metadataBranch(list) : null };
}

// The branch of a main entry git named with no work tree: a folder that is there and holds no checkout is a
// repository's metadata directory, and the only checkout it stands for is the one asking. An entry that holds a
// checkout is a checkout of its own, as the entries of an attempt clone's source repository are, and names no branch
// for this folder; so does one whose folder is gone, which proves nothing about where this folder's branch stands.
function metadataBranch(list) {
  const main = list.find((each) => each.main === true);
  return typeof main?.path === 'string' && isDirectory(main.path) && !holdsCheckout(main.path) ? main.branch : null;
}

// Whether two absolute paths name the same folder: the same spelling, by the disk's own case rule (foldCase), or two
// spellings of one folder, each resolved once. The filesystem is asked only where the spellings differ, so the common
// case stays a string comparison, and a path that resolves elsewhere, or that cannot be resolved, names another folder.
function samePlace(one, other) {
  if (typeof one !== 'string' || typeof other !== 'string') return false;
  if (foldCase(one) === foldCase(other)) return true;
  const [first, second] = [resolvedPath(one), resolvedPath(other)];
  return first !== null && second !== null && foldCase(first) === foldCase(second);
}

// { plan, phase, slices }: the one local plan that resolves to this session's checkout `checkout`, by its file name,
// the phase word its own fields give (phaseOf), and how its slices are marked (sliceCounts), which counts the slices
// *marked* complete, since what a slice holds is what its caller declared and no gate checks it.
// Null when no plan resolves: `plans/` is absent or empty, no plan's `workspace_decision` names this checkout or its
// branch, or no checkout holds the folder at all. That is unsupported, not failed, so nothing is named in `errors`:
// most sessions have no plan, and a readable plan that names another branch has answered the question.
// `errors` gets the section's name where a read failed instead, and the section keeps what it could read: an entry that
// is no regular file this user owns or whose frontmatter block the readers refuse, two or more plans still matching
// once the `complete` ones are dropped, a selected plan whose own whole text no longer names this checkout, which is
// the file replaced between the two reads, a `plans/` that cannot be listed or that holds more entries than one scan
// reads, and a state folder inside a checkout or not the user's own (ownState and ownPath, which throw), and a checkout
// resolved without the worktree list (`listed: false`, planCheckout) that no plan named: the branch is the identifier
// such a checkout cannot carry, so "no plan" would stand in for the list that could not be read.
// It starts no process: `checkout` comes from the worktree list the worktrees section already read.
export function progressSection(ctx, checkout, errors) {
  if (checkout === null) return null;
  const dir = ownPath(ctx, path.join(ownState(ctx), 'plans'));
  const { matched, unread } = matchingPlans(dir, checkout);
  if (unread) errors.add('progress');
  // Of two or more matching plans the `complete` ones are finished, so a live plan on the same branch is the session's.
  // Two still left is the reader not knowing which plan is in force, which it says rather than counting the wrong one's
  // slices; never a tie-break by modification time, which records when any session last marked a slice.
  const live = matched.length > 1 ? matched.filter(({ status }) => status !== 'complete') : matched;
  if (live.length > 1) errors.add('progress');
  // No plan named a checkout the worktree list could not complete is no answer: the branch such a checkout carries none
  // of is an identifier a plan of this session may be named by, and the section says which read failed.
  if (live.length !== 1) {
    if (live.length === 0 && checkout.listed === false) errors.add('progress');
    return null;
  }
  const [{ name }] = live;
  const read = readOwnFile(path.join(dir, name), { cap: PLANS_SCAN.cap });
  const facts = read === null ? null : factsOf(read.text);
  // The phase and the counts both come from these bytes, and the match is checked against them again: a plan the scan
  // selected from its head and a session replaced in the moment between the two reads — `aidrian plan` writes a plan by
  // replacing the file — would otherwise give a phase from the revision that matched beside counts from the one that
  // followed. A revalidation that fails is a read that could not finish, so the section keeps the name alone and says so.
  if (facts === null || !namesCheckout(facts.decision, checkout)) {
    errors.add('progress');
    return { plan: name, phase: null, slices: null };
  }
  return { plan: name, phase: phaseOf(facts.status, facts.counts), slices: facts.counts };
}

// What the plan `text` holds, or null when the parser refuses it: a plan `aidrian plan` would refuse to mark is a plan
// the section refuses to count, from the same code. One parse gives the decision, the status, and the counts together.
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
    else if (head !== null && namesCheckout(head.decision, checkout)) matched.push({ name, status: head.status });
  }
  return { matched, unread };
}

// What a candidate's head says: UNREAD when the read or the frontmatter block failed, which the caller reports rather
// than reading as "not this session's", since such a file could be this session's plan.
const UNREAD = Symbol('unread');

// { decision, status } of the frontmatter in the head of `file`; null when the file is no plan of this shape.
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
    return { decision: workspaceDecision(head), status: planStatus(head) };
  } catch {
    return UNREAD;
  }
}

// Whether a plan's `workspace_decision` names the checkout. Each identifier gives its own verdict: true when it names
// this checkout, false when it names another, and null when the plan or the checkout does not carry it. A match needs
// one true and no false, so a plan that carries both keys must have both naming this checkout. Each disagreement is a
// plan of another task: a `worktree_path` of this checkout beside a `branch_name` of another branch is the plan of a
// worktree that has since switched branches, and a `branch_name` of this branch beside a `worktree_path` of another
// checkout is a worktree-bound plan of a clone that shares this one's origin, and so its state folder. Counting either
// would show another task's progress as this session's.
// A `worktree_path` names this checkout where it is a spelling of the path git lists (samePlace): git lists a worktree
// by its resolved path, while a plan carries the spelling its planner was given — `git.worktrees.dir` may point through
// a symlink, and `aidrian worktree new --plan` prints the configured spelling for the plan to record — so two spellings
// of one checkout are one checkout, and a path that resolves elsewhere is another. A relative `worktree_path`, such as
// the prose real plans hold, is no path to compare and so no identifier at all, and its `branch_name` alone still
// decides, as it does in the `new_branch` and `current_branch` modes, which carry no `worktree_path`. A checkout git
// lists with no branch, such as one detached during a rebase, carries no branch to compare either, so its path alone
// decides. A key that is absent, empty, or one the readers refuse is null and names neither.
function namesCheckout({ branchName, worktreePath }, checkout) {
  const verdicts = [
    worktreePath !== null && path.isAbsolute(worktreePath) ? samePlace(worktreePath, checkout.path) : null,
    branchName !== null && checkout.branch !== null ? branchName === checkout.branch : null,
  ];
  return verdicts.includes(true) && !verdicts.includes(false);
}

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
