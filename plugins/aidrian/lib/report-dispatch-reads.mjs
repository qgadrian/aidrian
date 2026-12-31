// The readers `aidrian report dispatches` reconciles a dispatch's artifacts with: the session's pull request ledger,
// git, and the forge (lib/report-dispatches.mjs holds the join and the view's text). Each one answers null for a read
// that failed, never an empty value, so the view says which read it has none from rather than reporting a branch as
// pushed or a pull request as ready from a read that never happened.

import { existsSync } from 'node:fs';

import { baseBranchTip } from './config-committed.mjs';
import { remoteIdentity } from './forges/index.mjs';
import { GIT_TIMEOUT_MS, mainRoot, runGit } from './git.mjs';
import { projectCheckouts } from './project.mjs';
import { readableBranch } from './report-dispatches.mjs';
import { existingSessionFolder } from './session-folder.mjs';
import { readLedger } from './session-prs.mjs';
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

// A remote's name as git takes one on a ref path: letters, digits and the few marks a name may hold, no leading dash.
// A value read from config passes this before it is built into a ref or given to a command.
const REMOTE_NAME = /^[A-Za-z0-9_.][A-Za-z0-9._/-]*$/u;

// One `git config --get <key>` in `root`: its value, `null` when the key is unset, which git answers with exit 1, and
// `undefined` when git did not answer at all, which is no reading that the key is unset. A key is built from a branch
// name the ref-name check already passed, so no text reaches git as an option.
function configValue(key, root, git) {
  const read = git(['config', '--get', key], root, READ);
  if (read.status === 0) return read.stdout.trim();
  return read.status === 1 ? null : undefined;
}

// The remote a branch pushes to, by name, as git resolves one: `branch.<name>.pushRemote`, then `remote.pushDefault`,
// then the branch's own `branch.<name>.remote`, then `origin`. It is read from the configuration rather than from
// `<branch>@{push}`, which answers the same `128` for a branch with no destination, a destination whose tracking ref
// has not been fetched yet, and a branch this checkout no longer holds: a name is what the configuration states, and
// a ref that is missing is a question about the push, not about where it goes.
// Null when a read gave no answer, so a lower setting never stands in for one that could not be read, and when a value
// is there and is no name git would take on a ref path.
function pushRemote(branch, root, git) {
  let named = 'origin';
  for (const key of [`branch.${branch}.pushRemote`, 'remote.pushDefault', `branch.${branch}.remote`]) {
    const value = configValue(key, root, git);
    if (value === undefined) return null;
    if (value !== null) {
      named = value;
      break;
    }
  }
  return REMOTE_NAME.test(named) ? named : null;
}

// Whether a remote maps its branches to tracking refs by a refspec of its own, `remote.<name>.push`: where it does,
// `refs/remotes/<remote>/<branch>` is no longer the ref that branch pushes to, and this view makes no attempt to apply
// a refspec. `null` when the read gave no answer, which is the same unread state.
function mapsItsOwnRefs(remote, root, git) {
  const value = configValue(`remote.${remote}.push`, root, git);
  return value === undefined ? null : value !== null;
}

// The `push.default` values under which a branch pushes to a branch of its own name on the remote: git's own default,
// `simple` and `current`, which push the current branch by its name, and `matching`, which pushes every branch to the
// one named like it. `upstream` and `tracking` push to the branch `branch.<name>.merge` names instead, which may carry
// another name entirely, and `nothing` pushes nothing without an explicit refspec.
const SAME_NAME_PUSH = new Set(['simple', 'current', 'matching']);

// The branch a push lands on at its remote, as the configuration states it: the branch's own name under the values of
// `push.default` that push by name, and `branch.<name>.merge` under `upstream` and `tracking`, which push to the branch
// whose changes this one integrates and whose name may differ. `null` where no read answered, where `push.default` is
// a value this view does not resolve, as `nothing` is, and where `upstream` names no `merge` branch, which is a push
// git itself refuses: the comparison is then unread rather than made against a ref of the local branch's name.
function pushBranch(branch, root, git) {
  const mode = configValue('push.default', root, git);
  if (mode === undefined) return null;
  if (mode === null || SAME_NAME_PUSH.has(mode)) return branch;
  if (!['upstream', 'tracking'].includes(mode)) return null;
  const merge = configValue(`branch.${branch}.merge`, root, git);
  if (typeof merge !== 'string') return null;
  const named = merge.replace(/^refs\/heads\//u, '');
  return readableBranch(named) ? named : null;
}

// Whether the checkout `cwd` holds uncommitted work: `{ dirty, applies }`. `dirty` is null when git did not answer, and
// `applies` false when there is no such folder, as a removed worktree leaves. `--no-optional-locks`, because this folder
// is another agent's live worktree: a plain `git status` may take the index lock to write refreshed stat data, and this
// report writes nothing (`lib/main-commits.mjs` reads the shared main checkout the same way).
// `--untracked-files=normal` is given rather than left to the default: `status.showUntrackedFiles=no` in any config
// would otherwise answer "clean" for a checkout whose only work is the files an agent has just written, which is the
// one kind of unlanded work this view exists to find.
function dirtyTree(cwd, git) {
  if (typeof cwd !== 'string' || !existsSync(cwd)) return { dirty: null, applies: false };
  const read = git(['--no-optional-locks', 'status', '--porcelain', '--untracked-files=normal'], cwd, READ);
  return { dirty: read.status === 0 ? read.stdout.trim() !== '' : null, applies: true };
}

// The repository a remote pushes to, as `remoteIdentity` reads the URL `git remote get-url --push <remote>` gives,
// which is `remote.<name>.pushurl` when it is set and the fetch URL otherwise. `{ repo, failed }`: `repo` is null when
// that URL names no repository, such as a folder on this machine, and `failed` says a read gave no answer at all,
// which is never a repository of its own.
function remoteRepository(name, root, git) {
  const read = git(['remote', 'get-url', '--push', name], root, READ);
  if (read.status !== 0) return { repo: null, failed: true };
  const repo = remoteIdentity(read.stdout.trim());
  return { repo: repo === null ? null : `${repo.host}/${repo.path}`, failed: false };
}

// `({ branch, cwd, repo }) => facts | null`: what became of one branch a dispatch pushed, read in the project's own
// checkout, since every checkout of a repository shares its refs. `local` says this checkout still has a branch of that
// name, as a merged and cleaned-up one no longer does, `pushed` says its remote has one, `unpushed` how many commits of
// it that remote does not have, `dirty` whether the checkout the branch is in holds uncommitted work, `behind` how far
// the branch is behind the base branch, and `worktree` that folder while it is there.
// `failed` is any read this reader attempted and did not get an answer to, so a dispatch whose stranded work could not
// be checked for is never counted as settled; a `dirty` of null for a folder that is gone is no such read.
// `foreign` is a branch whose own push destination is not the repository the artifact was recorded under, which
// includes every branch while that destination cannot be named: what it pushed is then unread rather than read from a
// ref of some other remote, and the view never settles such a dispatch.
// Null for a branch git would refuse, so no ledger row reaches git as an argument.
export function branchReader(project, { git = runGit, base } = {}) {
  const root = project.root;
  // The base branch as a commit, from names a working copy cannot set (lib/config-committed.mjs); null when git could
  // not read one, which leaves `behind` unread rather than counted against this checkout's own `main`.
  base ??= baseBranchTip(root, () => READ);
  return ({ branch, cwd, repo = null }) => {
    if (!readableBranch(branch)) return null;
    const local = hasRef(`refs/heads/${branch}`, root, git);
    const tree = dirtyTree(cwd, git);
    const failedTree = local === null || (tree.applies && tree.dirty === null);
    const facts = { local, dirty: tree.dirty, worktree: tree.applies ? cwd : null };
    // Whether the artifact is another repository's is read whether or not a branch of that name is here: a branch this
    // checkout no longer holds is no reason to call its repository this one's.
    const destination = repo === null ? null : pushDestination(branch, root, git);
    const foreign = destination !== null && !destination.failed && destination.repo !== repo;
    const unreadable = failedTree || Boolean(destination?.failed);
    if (local !== true || foreign) {
      // Nothing of a remote this checkout's refs do not answer for, and nothing of a branch that is not here: the base
      // comparison needs a local branch too.
      const behind = local === true && base ? countCommits(`refs/heads/${branch}..${base}`, root, git) : null;
      return { ...facts, pushed: null, unpushed: null, behind, foreign, failed: unreadable || (local === true && behind === null) };
    }
    const remote = remoteFacts({ branch, destination, root, git, base });
    return { ...facts, ...remote, failed: unreadable || remote.failed };
  };
}

// Where a branch pushes, and to which repository: `{ ref, repo, failed }`. `ref` is the remote-tracking ref of its push
// remote (pushRemote), or null where there is none to compare — a remote that maps its branches by a refspec of its
// own, whose ref may be another branch's, and a setting no read answered. `repo` is that remote's own repository, and
// `failed` says the repository itself could not be read, which is never a repository of its own and never a reading
// that the branch belongs elsewhere. The two are apart because a refspec hides the ref and not the repository: such an
// artifact is still judged foreign or not, while what it pushed stays unread.
function pushDestination(branch, root, git) {
  const name = pushRemote(branch, root, git);
  if (name === null) return { ref: null, repo: null, failed: true };
  const mapped = mapsItsOwnRefs(name, root, git);
  const landing = mapped === false ? pushBranch(branch, root, git) : null;
  const { repo, failed } = remoteRepository(name, root, git);
  // A refspec read that gave no answer, and a destination branch no configuration resolves, are failed reads of their
  // own, and reach `failed` rather than `ref` alone: a branch this checkout no longer holds never reaches the remote
  // reads, so only `failed` carries them there.
  return { ref: landing === null ? null : `refs/remotes/${name}/${landing}`, repo, failed: failed || mapped === null || (mapped === false && landing === null) };
}

// What the remote and the base say about a branch this checkout holds: `{ pushed, unpushed, behind, foreign, failed }`.
// `destination` is pushDestination's, already read where the artifact names a repository: the ledger records the
// repository a push went to, so a branch that pushes somewhere else has its commits unread rather than counted against
// a ref that answers for another repository, and one whose destination could not be read is unread for that reason.
// An artifact with no repository of its own, as a checkout git listed has, is read against its destination as it is.
function remoteFacts({ branch, destination, root, git, base }) {
  const head = `refs/heads/${branch}`;
  const behind = base ? countCommits(`${head}..${base}`, root, git) : null;
  const where = destination ?? pushDestination(branch, root, git);
  const remote = where.ref;
  if (where.failed || remote === null) return { pushed: null, unpushed: null, behind, foreign: false, failed: true };
  const pushed = hasRef(remote, root, git);
  // With no remote branch of that name, every commit the branch holds past the base is unpushed.
  const range = pushed === true ? `${remote}..${head}` : base && `${base}..${head}`;
  const unpushed = pushed === null || !range ? null : countCommits(range, root, git);
  return { pushed, unpushed, behind, foreign: false, failed: pushed === null || unpushed === null || behind === null };
}

// `(refs) => rows`: the forge's row per pull request the dispatches named, in the order asked, with null for each ref
// it resolved to none. One call for them all (changesState). A call that fails throws, which the view reads as every
// ref unread: a thrown call and a branch with no pull request both answer nothing, and only the throw tells them apart.
export const changesReader = (forge) => (refs) => forge.changesState(refs);
