// The readers `aidrian report dispatches` reconciles a dispatch's artifacts with: the session's pull request ledger,
// git, and the forge (lib/report-dispatches.mjs holds the join and the view's text). Each one answers null for a read
// that failed, never an empty value, so the view says which read it has none from rather than reporting a branch as
// pushed or a pull request as ready from a read that never happened.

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
// main checkout among them, since an agent can leave work in any of them. It is git's own list and not a record of what
// was created, so a worktree removed and made again at another path is read where it is now, and one made by any means
// at all is read, not only one `aidrian worktree new` recorded. A checkout on no branch, as a detached one is, carries
// no name to compare against a remote: it is answered with `branch: null`, which the view counts and says it did not
// read, rather than leaving the gap unsaid. Null when git could not list them, which the view reports as a read it has
// none from.
export function worktreeReader(project, { git = runGit } = {}) {
  return () => {
    const main = mainRoot(project.root, READ);
    if (typeof main !== 'string') return null;
    try {
      return listWorktrees(main, { timeoutMs: READ.timeout, killSignal: READ.killSignal })
        .map((tree) => ({ branch: typeof tree.branch === 'string' ? tree.branch : null, cwd: tree.path ?? null }));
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

// The remote-tracking ref the branch pushes to, `<branch>@{push}`, which git resolves from `branch.<name>.pushRemote`,
// `remote.pushDefault`, and then the branch's own upstream: in a triangular setup a branch fetches from one remote and
// pushes to another, and what says whether work left this machine is where it goes, never where it comes from. Null
// when the branch has none, and `undefined` when git did not answer, which leaves the remote state unread.
// The value is read back as a remote-tracking ref, so no part of git's answer reaches it as an option.
function pushRef(branch, root, git) {
  const read = git(['rev-parse', '--symbolic-full-name', `${branch}@{push}`], root, READ);
  if (read.status !== 0) return read.status === 128 ? null : undefined;
  const ref = read.stdout.trim();
  return /^refs\/remotes\/[^\s]+$/u.test(ref) ? ref : null;
}

// Whether the checkout `cwd` holds uncommitted work: `{ dirty, applies }`. `dirty` is null when git did not answer, and
// `applies` false when there is no such folder, as a removed worktree leaves. `--no-optional-locks`, because this folder
// is another agent's live worktree: a plain `git status` may take the index lock to write refreshed stat data, and this
// report writes nothing (`lib/main-commits.mjs` reads the shared main checkout the same way).
function dirtyTree(cwd, git) {
  if (typeof cwd !== 'string' || !existsSync(cwd)) return { dirty: null, applies: false };
  const read = git(['--no-optional-locks', 'status', '--porcelain'], cwd, READ);
  return { dirty: read.status === 0 ? read.stdout.trim() !== '' : null, applies: true };
}

// Whether the artifact's repository is one this checkout's own refs answer for: false for another repository, and for
// one this checkout cannot name at all, since a local `origin/<branch>` then says nothing about where the push went.
function ownRepository(repo, ours) {
  if (repo === null) return true;
  return ours === null ? false : repo === ours;
}

// `({ branch, cwd, repo }) => facts | null`: what became of one branch a dispatch pushed, read in the project's own
// checkout, since every checkout of a repository shares its refs. `local` says this checkout still has a branch of that
// name, as a merged and cleaned-up one no longer does, `pushed` says its remote has one, `unpushed` how many commits of
// it that remote does not have, `dirty` whether the checkout the branch is in holds uncommitted work, `behind` how far
// the branch is behind the base branch, and `worktree` that folder while it is there.
// `failed` is any read this reader attempted and did not get an answer to, so a dispatch whose stranded work could not
// be checked for is never counted as settled; a `dirty` of null for a folder that is gone is no such read.
// `foreign` is an artifact of a repository this checkout's refs do not answer for, its own origin unreadable included:
// its commits are not read rather than read from a branch of the same name here, and the view never settles such a
// dispatch. Null for a branch git would refuse, so no ledger row reaches git as an argument.
export function branchReader(project, { git = runGit, base, origin } = {}) {
  const root = project.root;
  // The base branch as a commit, from names a working copy cannot set (lib/config-committed.mjs); null when git could
  // not read one, which leaves `behind` unread rather than counted against this checkout's own `main`.
  base ??= baseBranchTip(root, () => READ);
  // Origin as this checkout fetches from it. A read that failed and a remote with no forge identity both leave the
  // repository unnamed, which no artifact's repository matches.
  origin ??= originOf(root).repo;
  const ours = origin === null ? null : `${origin.host}/${origin.path}`;
  return ({ branch, cwd, repo = null }) => {
    if (!readableBranch(branch)) return null;
    const foreign = !ownRepository(repo, ours);
    const local = hasRef(`refs/heads/${branch}`, root, git);
    const tree = dirtyTree(cwd, git);
    const facts = { local, dirty: tree.dirty, worktree: tree.applies ? cwd : null, foreign };
    const failedTree = local === null || (tree.applies && tree.dirty === null);
    if (local !== true) return { ...facts, pushed: null, unpushed: null, behind: null, failed: failedTree };
    const remote = remoteFacts({ branch, foreign, root, git, base });
    return { ...facts, ...remote, failed: failedTree || remote.failed };
  };
}

// What the remote and the base say about a branch this checkout holds: `{ pushed, unpushed, behind, failed }`. A
// foreign branch's remote is not asked about at all, so its `pushed` and `unpushed` are unread and no read failed.
function remoteFacts({ branch, foreign, root, git, base }) {
  const head = `refs/heads/${branch}`;
  const behind = base ? countCommits(`${head}..${base}`, root, git) : null;
  if (foreign) return { pushed: null, unpushed: null, behind, failed: behind === null };
  const tracked = pushRef(branch, root, git);
  const remote = tracked ?? `refs/remotes/origin/${branch}`;
  const pushed = tracked === undefined ? null : hasRef(remote, root, git);
  // With no remote branch of that name, every commit the branch holds past the base is unpushed.
  const range = pushed === true ? `${remote}..${head}` : base && `${base}..${head}`;
  const unpushed = pushed === null || !range ? null : countCommits(range, root, git);
  return { pushed, unpushed, behind, failed: pushed === null || unpushed === null || behind === null };
}

// `(refs) => rows`: the forge's row per pull request the dispatches named, in the order asked, with null for each ref
// it resolved to none. One call for them all (changesState). A call that fails throws, which the view reads as every
// ref unread: a thrown call and a branch with no pull request both answer nothing, and only the throw tells them apart.
export const changesReader = (forge) => (refs) => forge.changesState(refs);
