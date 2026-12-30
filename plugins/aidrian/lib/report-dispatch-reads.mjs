// The readers `aidrian report dispatches` reconciles a dispatch's artifacts with: the session's pull request ledger and
// worktree record, git, and the forge (lib/report-dispatches.mjs holds the join and the view's text). Each one answers
// null for a read that failed, never an empty value, so the view says which read it has none from rather than reporting
// a branch as pushed or a pull request as ready from a read that never happened.

import { existsSync } from 'node:fs';

import { baseBranchTip } from './config-committed.mjs';
import { GIT_TIMEOUT_MS, mainRoot, runGit } from './git.mjs';
import { projectCheckouts } from './project.mjs';
import { readableBranch } from './report-dispatches.mjs';
import { existingSessionFolder } from './session-folder.mjs';
import { readLedger } from './session-prs.mjs';
import { originOf } from './session-snapshot-state.mjs';
import { listWorktrees } from './worktree.mjs';

// What one call of this view gives git. A view is a reader: a call past its limit is stopped and the read it belongs to
// answers null, rather than holding the command.
const READ = Object.freeze({ timeout: GIT_TIMEOUT_MS, killSignal: 'SIGKILL' });

// `(sessionId) => rows | null`: the pull request ledger of a session folder under `state`, as the snapshot reads
// another session's (lib/session-links.mjs), or null when the folder or the file is refused. A session with no folder
// yet has written no row, which is an empty ledger and no failure.
export function ledgerReader(project, state) {
  const checkouts = projectCheckouts(project);
  return (sessionId) => {
    if (state === null || !Array.isArray(checkouts)) return null;
    const { folder, refused } = existingSessionFolder(state, sessionId, { checkouts });
    if (folder === null) return refused ? null : [];
    return readLedger(folder);
  };
}

// `() => [{ branch, cwd }] | null`: the checkouts of this repository git lists now, each with the branch it is on, the
// main checkout left out. It is git's own list and not a record of what was created, so a worktree removed and made
// again at another path is read where it is now, and one made by any means at all is read, not only one
// `aidrian worktree new` recorded. Null when git could not list them, which the view reports as a read it has none from.
export function worktreeReader(project, { git = runGit } = {}) {
  return () => {
    const main = mainRoot(project.root, READ);
    if (typeof main !== 'string') return null;
    try {
      return listWorktrees(main, { timeoutMs: READ.timeout, killSignal: READ.killSignal })
        .filter((tree) => !tree.main && typeof tree.branch === 'string')
        .map((tree) => ({ branch: tree.branch, cwd: tree.path ?? null }));
    } catch {
      return null;
    }
  };
}

// `git rev-list --count <range>` in `root`, or null when git did not answer.
function countCommits(range, root, git) {
  const read = git(['rev-list', '--count', range], root, READ);
  const count = read.status === 0 ? Number(read.stdout.trim()) : NaN;
  return Number.isSafeInteger(count) ? count : null;
}

// Whether `ref` names a commit in `root`: true, false, or null when git did not answer.
function hasRef(ref, root, git) {
  const read = git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], root, READ);
  if (read.status === 0) return true;
  return read.status === 1 ? false : null;
}

// Whether the checkout `cwd` holds uncommitted work: true, false, or null when git did not answer, and null with
// `applies` false when there is no such folder, as a removed worktree leaves. `--no-optional-locks`, because this folder
// is another agent's live worktree: a plain `git status` may take the index lock to write refreshed stat data, and this
// report writes nothing (`lib/main-commits.mjs` reads the shared main checkout the same way).
function dirtyTree(cwd, git) {
  if (typeof cwd !== 'string' || !existsSync(cwd)) return { dirty: null, applies: false };
  const read = git(['--no-optional-locks', 'status', '--porcelain'], cwd, READ);
  return { dirty: read.status === 0 ? read.stdout.trim() !== '' : null, applies: true };
}

// `({ branch, cwd, repo }) => facts | null`: what became of one branch a dispatch pushed, read in the project's own
// checkout, since every checkout of a repository shares its refs. `local` says this checkout still has a branch of that
// name, as a merged and cleaned-up one no longer does, `pushed` says origin has one, `unpushed` how many commits of it
// the remote does not have, `dirty` whether the worktree the dispatch worked in holds uncommitted work, `behind` how
// far the branch is behind the base branch, and `worktree` that folder while it is there.
// `failed` is any read this reader attempted and did not get an answer to, so a dispatch whose stranded work could not
// be checked for is never counted as settled; a `dirty` of null for a worktree that is gone is no such read.
// `foreign` is an artifact of another repository than origin's, whose refs this checkout does not hold: its commits are
// not read rather than read from a branch of the same name here.
// Null for a branch git would refuse, so no ledger row reaches git as an argument.
export function branchReader(project, { git = runGit, base, origin } = {}) {
  const root = project.root;
  // The base branch as a commit, from names a working copy cannot set (lib/config-committed.mjs); null when git could
  // not read one, which leaves `behind` unread rather than counted against this checkout's own `main`.
  base ??= baseBranchTip(root, () => READ);
  origin ??= originOf(root).repo;
  const ours = origin === null ? null : `${origin.host}/${origin.path}`;
  return ({ branch, cwd, repo = null }) => {
    if (!readableBranch(branch)) return null;
    // An artifact of another repository: origin's refs say nothing about what that remote holds, so the commits it has
    // are unread. The worktree and the local branch are this checkout's own facts, so they are still read: a branch
    // pushed to a fork can hold uncommitted work here just the same.
    const foreign = repo !== null && ours !== null && repo !== ours;
    const head = `refs/heads/${branch}`;
    const remote = `refs/remotes/origin/${branch}`;
    const pushed = foreign ? null : hasRef(remote, root, git);
    const local = hasRef(head, root, git);
    if (local !== true) {
      const { dirty, applies } = dirtyTree(cwd, git);
      return { local, pushed, unpushed: null, dirty, behind: null, worktree: applies ? cwd : null, foreign, failed: local === null || (!foreign && pushed === null) || (applies && dirty === null) };
    }
    // With no remote branch of that name, every commit the branch holds past the base is unpushed.
    const range = pushed === true ? `${remote}..${head}` : base && `${base}..${head}`;
    const unpushed = foreign || pushed === null || !range ? null : countCommits(range, root, git);
    const behind = base ? countCommits(`${head}..${base}`, root, git) : null;
    const { dirty, applies } = dirtyTree(cwd, git);
    return {
      local,
      pushed,
      unpushed,
      dirty,
      behind,
      worktree: applies ? cwd : null,
      foreign,
      // Every read this one attempted: the two refs, the commits the remote lacks, how far behind the base it is, and
      // the worktree's own status where there is a worktree to ask about. A foreign artifact's remote reads are not
      // attempted at all, and the view keeps such a dispatch unsettled by `foreign` itself.
      failed: !foreign && (pushed === null || unpushed === null || behind === null || (applies && dirty === null)),
    };
  };
}

// `(refs) => rows`: the forge's row per pull request the dispatches named, in the order asked, with null for each ref
// it resolved to none. One call for them all (changesState). A call that fails throws, which the view reads as every
// ref unread: a thrown call and a branch with no pull request both answer nothing, and only the throw tells them apart.
export const changesReader = (forge) => (refs) => forge.changesState(refs);
