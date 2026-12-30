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
import { checkoutHolding, headText, placeIndex, processUid, readOwnFile, resolvedPath } from './fs.mjs';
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

// { plan, phase, slices, branch, checkout }: the one local plan that resolves to one of this session's candidate
// checkouts, `groups` as planCheckouts gives them (lib/session-plan-checkouts.mjs), by its file name, the phase word its
// own fields give (phaseOf), and how its slices are marked (sliceCounts), which counts the slices *marked* complete, since
// what a slice holds is what its caller declared and no gate checks it.
// `branch` is the branch the checkout that matched is on, as the worktree list carries it, or null where that checkout
// is on none and where the whole-text recheck failed, and `checkout` is that checkout's own path, as git lists it, null
// on the same terms. Both leave the section as keys of their own: together they are what the `review` section ties a
// pull request to this plan by — the branch, and whose branch it is, since origin is read in one checkout a snapshot and
// git resolves it per checkout (lib/session-snapshot.mjs sharedOrigin) — and nothing else reads either.
// The groups are tried in order and **the first group with any match decides, a refusal included**, so the groups after
// it are never pulled. Within a group the rules are the shipped ones: a plan matches a checkout by path with its
// `branch_name` as a refusal alone (namesCheckout), the `complete` plans are dropped where two or more match, two still
// live refuse, and one plan matched through two candidates of one group is one plan, since the scan holds each entry of
// `plans/` once. A marked group, `{ marked, listed }` (lib/session-plan-marks.mjs markedGroups), matches a plan by its
// file name instead (markedIndex), with the same rules inside it; its record is read only once the scan holds a plan.
// Null when no plan resolves: `plans/` is absent or empty, no plan's `workspace_decision` names a candidate, or no
// group holds a candidate at all. That is unsupported, not failed, so nothing is named in `errors`: most sessions
// have no plan, a readable plan that names another checkout has answered the question, a plan written in the
// `current_branch` or `new_branch` mode carries no `worktree_path`, so it names no checkout at all, and one whose
// `branch_name` is not the branch that checkout is on is another task's.
// `errors` gets the section's name where a read failed instead, and the section keeps what it could read: an entry that
// is no regular file this user owns or whose frontmatter block the readers refuse, two or more plans still matching once
// the `complete` ones are dropped, a selected plan whose own whole text no longer names the group that matched it or
// whose own `complete` crossed between the two reads where that status selected it — both the file replaced between
// those reads — a `plans/` that cannot be listed or that holds more entries than one scan reads, a `links.jsonl` the
// groups could not be built from (planCheckouts), a `plans.jsonl` of the session's own that cannot be read or a session folder refused, and a state folder inside a checkout or not the user's own (ownState
// and ownPath, which throw).
// It starts no process: every candidate comes from the worktree list the worktrees section already read, the folder git
// named for this one when the project was opened, and the rows the `links` section reads through the same reader.
export function progressSection(ctx, groups, errors) {
  let scan = null;
  // One place reader a snapshot: every spelling a plan or a candidate carries is resolved at most once, over every
  // group, every plan of the scan, and the whole-text recheck of the one that matched (lib/fs.mjs placeIndex).
  const places = placeIndex();
  for (const group of groups) {
    const marked = Array.isArray(group) ? null : group;
    if (marked === null && group.length === 0) continue;
    scan ??= planScan(ownPath(ctx, path.join(ownState(ctx), 'plans')));
    if (scan.unread) errors.add('progress');
    // No plan in `plans/` can be named by a mark, so the record is not read: nothing it holds could change the answer.
    if (marked !== null && scan.heads.length === 0) return null;
    const names = marked?.marked() ?? null;
    if (marked !== null && names === null) {
      errors.add('progress');
      return null;
    }
    if (names?.size === 0) continue;
    const named = marked === null ? checkoutIndex(group, places) : markedIndex(names, marked.listed(), places);
    const matched = scan.heads.filter(({ name, head }) => named(head, name) !== null);
    // Of two or more matching plans the `complete` ones are finished, so a live plan of the same candidates is the
    // session's. Two still left is the reader not knowing which plan is in force, which it says rather than counting the
    // wrong one's slices; never a tie-break by modification time, which records when any session last marked a slice,
    // and never one by a row's own time, since the newest worktree a session created is not the task in flight.
    const live = matched.length > 1 ? matched.filter(({ head }) => head.status !== 'complete') : matched;
    if (live.length > 1) {
      errors.add('progress');
      return null;
    }
    if (live.length === 1) return countedPlan(scan.dir, live[0], matched.length > 1, named, errors);
  }
  return null;
}

// The resolved plan `name` of `dir` read whole: { plan, phase, slices }, or its name with no counts and `progress` in
// `errors` where the whole read no longer agrees with the head the scan selected it by.
// The phase and the counts both come from these bytes, and the match is checked against the group again: a plan the
// scan selected from its head and a session replaced in the moment between the two reads — `aidrian plan` writes a plan
// by replacing the file — would otherwise give a phase from the revision that matched beside counts from the one that
// followed. A revalidation that fails is a read that could not finish, so the section keeps the name alone and says so.
// With `selected`, two or more plans matched and this one was selected by its own `complete`, so the same holds for
// that status: one that crossed the boundary between the reads was selected by a status it no longer carries, and
// dropping the finished ones would now leave none live at all, so neither plan may be counted.
function countedPlan(dir, { name, head }, selected, named, errors) {
  const read = readOwnFile(path.join(dir, name), { cap: PLANS_SCAN.cap });
  const facts = read === null ? null : factsOf(read.text);
  const reselected = selected && facts !== null && (facts.status === 'complete') !== (head.status === 'complete');
  const checkout = facts === null ? null : named(facts, name);
  if (facts === null || reselected || checkout === null) {
    errors.add('progress');
    return { plan: name, phase: null, slices: null, branch: null, checkout: null };
  }
  return { plan: name, phase: phaseOf(facts.status, facts.counts), slices: facts.counts, branch: checkout.branch, checkout: checkout.path };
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

// The one scan of `dir`: { dir, heads, unread }. `heads` is every entry that could be a plan, as its head reads
// (planHead), `[{ name, head }]` in name order, and `unread` whether an entry that could be one could not be read. A
// folder that is not there holds no plan and is no failure; one that cannot be listed, or that holds more `.md` entries
// than one scan reads, throws, so the section is null with its name in `errors`. Each candidate is read head-first,
// no-follow, non-blocking, and own-uid (headText), never whole: that is what keeps a folder of 131 plans and 6.4 MB
// from becoming a per-minute read. One scan serves every candidate group, so a second group costs no listing and no
// second head read; the matching itself is done in memory, against the group's checkouts.
function planScan(dir) {
  if (!existsSync(dir)) return { dir, heads: [], unread: false };
  const names = readdirSync(dir).filter((name) => name.endsWith('.md')).sort();
  if (names.length > PLANS_SCAN.entries) throw new Error(`${names.length} plans is more than one scan reads`);
  const uid = processUid() ?? undefined;
  const heads = [];
  let unread = false;
  for (const name of names) {
    const head = planHead(path.join(dir, name), uid);
    if (head === UNREAD) unread = true;
    else if (head !== null) heads.push({ name, head });
  }
  return { dir, heads, unread };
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

// Which checkout of `group` a plan names, as `(plan) => checkout | null`, over the place reader `places`.
//
// The path is the one identifier a plan is *found* by: a plan names a folder, and this folder is the one the session is
// in, so a plan whose `worktree_path` names another folder, or no folder at all, is no plan of this session whatever
// branch it carries. A branch never says which checkout of it a session is in, so none ever earns a match: a plan
// carrying this checkout's branch and no path resolves to nothing.
// `branch_name` only ever takes a match away (otherBranch): a worktree switched to another task's branch, or recreated
// at the same path for another task, leaves a plan whose path still names this folder, and counting it would show a
// stale plan's progress as this session's. Where either side carries no branch — a detached checkout, a checkout git's
// own folder named, a plan with no `branch_name` — the path's verdict stands alone.
// The path names a checkout where it is a spelling of the path git lists (samePlace): git lists a worktree by its
// resolved path, while a plan carries the spelling its planner was given — `git.worktrees.dir` may point through a
// symlink, and `aidrian worktree new --plan` prints the configured spelling for the plan to record — so two spellings
// of one checkout are one checkout, and a spelling that reaches another folder, or that no folder answers for, is
// another checkout. A relative `worktree_path`, such as the prose real plans hold, is no path to compare, and a key
// that is absent, empty, or one the readers refuse is null: the `current_branch` and `new_branch` modes carry no
// `worktree_path` at all, so such a plan names no checkout and resolves to no session.
//
// **That verdict, by lookup rather than by a pass over the group.** The candidates a plan's path could name are those
// whose own path is the plan's very spelling and those whose folder is the plan's folder — together exactly the
// checkouts samePlace answers true for — so the first of them the branches do not refuse is the match that asking every
// pair in group order would find. The spelling is tried first and the disk only once it leaves no match, so a plan
// whose path is a candidate's own spelling asks nothing, exactly as the pairwise form's `one === other` did; of two
// candidates of one group that both match one plan, which cannot arise from a list git answered, the spelling decides.
// The group is indexed once and `places` resolves each spelling once, over every plan of the scan and the whole-text
// recheck of the one that matched, so hundreds of retained plans against dozens of linked worktrees cost hundreds plus
// dozens of filesystem calls rather than one for each side of every differing pair.
// `refuses(named, branch)` is the branch rule, otherBranch unless its caller gives another.
function checkoutIndex(group, places, refuses = otherBranch) {
  const spelled = new Map();
  for (const checkout of group) spelled.set(checkout.path, [...(spelled.get(checkout.path) ?? []), checkout]);
  let folders = null;
  const byFolder = () => {
    folders ??= group.reduce((found, checkout) => {
      const real = places.folderOf(checkout.path);
      return real === null ? found : found.set(real, [...(found.get(real) ?? []), checkout]);
    }, new Map());
    return folders;
  };
  return (plan) => {
    if (plan.worktreePath === null || !path.isAbsolute(plan.worktreePath)) return null;
    const allowed = (checkout) => !refuses(plan.branchName, checkout.branch);
    const spelling = (spelled.get(plan.worktreePath) ?? []).find(allowed);
    if (spelling !== undefined) return spelling;
    const real = places.folderOf(plan.worktreePath);
    return real === null ? null : byFolder().get(real)?.find(allowed) ?? null;
  };
}

// Which checkout a plan of a marked group ties to, as `(plan, name) => checkout | null`: null when the plan's file name
// `name` is not among `names`, the group's marks; else the checkout of `listed`, the worktree list's, that the plan's
// own `worktree_path` spells, found as checkoutIndex finds one with the plan's `branch_name` refusing an entry on a
// branch it does not name (shortBranch), or UNTIED where none is left. A mark names the plan itself, not a folder whose
// ownership can lapse, so neither the path nor the branch decides the match; the checkout serves the `review` section's
// tie alone, and an untied plan keeps its fraction. The branch still refuses the tie: a worktree switched from the
// plan's branch to another task's would otherwise tie that task's pull request, and its review, to this plan.
function markedIndex(names, listed, places) {
  const tie = checkoutIndex(listed, places, shortBranch);
  return (plan, name) => (names.has(name) ? tie(plan) ?? UNTIED : null);
}
const UNTIED = Object.freeze({ path: null, branch: null });

// Whether the plan and the checkout name different branches, each of them naming one.
const otherBranch = (named, branch) => typeof named === 'string' && typeof branch === 'string' && named !== branch;

// otherBranch, except that a `branch_name` naming the checkout's branch without its leading folders, as `x` names
// `feat/x`, is that branch: a planner may record the short name, and the marked plan is still on its own branch.
const shortBranch = (named, branch) => otherBranch(named, branch) && !branch.endsWith(`/${named}`);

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
