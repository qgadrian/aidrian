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

// Every value of `git config --get-all -z <key>` in `root`: the list, `null` when the key is unset, which git answers
// with exit 1, and `undefined` when git did not answer at all. A key holding several values, as a remote's refspecs do,
// is read whole rather than by its last.
// The values are NUL-terminated, and every record is kept: a value may hold a newline, and an empty value is a value
// git counts, so splitting lines and dropping the blank ones would read one value where git has two — which for an
// upstream is a configuration git itself refuses as ambiguous, while this view would resolve it to the one that is left.
// `-z` rather than its long form `--null`, since that is the spelling the kept-answer reader knows (lib/git-answers.mjs).
function configValues(key, root, git) {
  const read = git(['config', '--get-all', '-z', key], root, READ);
  if (read.status !== 0) return read.status === 1 ? null : undefined;
  const values = read.stdout.split('\0');
  // Each record ends with its own NUL, so the split leaves one empty tail that is no value of its own.
  values.pop();
  return values;
}

// Whether a remote fetches branches into the tracking namespace of its own name, which is what makes
// `refs/remotes/<remote>/<branch>` the ref a push to it shows up in. Unset is git's own
// `+refs/heads/*:refs/remotes/<remote>/*`, so it holds; a `remote.<name>.fetch` that maps `refs/heads/*` anywhere else
// does not, and one that maps it nowhere leaves this view no namespace to read. `null` when the read gave no answer.
function fetchesIntoItsOwn(remote, root, git) {
  const values = configValues(`remote.${remote}.fetch`, root, git);
  if (values === undefined) return null;
  if (values === null) return true;
  const branchSpecs = values.filter((spec) => spec.replace(/^\+/u, '').startsWith('refs/heads/*:'));
  return branchSpecs.length === 1 && branchSpecs[0].endsWith(`:refs/remotes/${remote}/*`);
}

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

// The branch a push lands on at `remote`, as the configuration states it: the branch's own name under the values of
// `push.default` that push by name, and `branch.<name>.merge` under `upstream` and `tracking`, which push to the branch
// whose changes this one integrates and whose name may differ. `null` where no read answered, where `push.default` is
// a value this view does not resolve, as `nothing` is, and where `upstream` names no `merge` branch or more than one,
// each of which git itself refuses as a push: the comparison is then unread rather than made against a ref of the
// local branch's name. `branch.<name>.merge` is read whole for that reason, since git's own `--get` answers the last of
// several values and would name a branch no push could land on.
// Under those two values the upstream is `branch.<name>.merge` **at `branch.<name>.remote`**, never at the push remote,
// and git refuses a push to any other remote outright (`setup_push_upstream`: "You are pushing to remote '<name>',
// which is not the upstream of your current branch"). So where the two remotes differ nothing is pushed at all, while
// the ref of the merge branch under the push remote may hold everything: that ref answers for another branch's work,
// and the landing branch is left unread.
function pushBranch(branch, remote, root, git) {
  const mode = configValue('push.default', root, git);
  if (mode === undefined) return null;
  if (mode === null || SAME_NAME_PUSH.has(mode)) return branch;
  if (!['upstream', 'tracking'].includes(mode)) return null;
  const tracked = configValue(`branch.${branch}.remote`, root, git);
  if (typeof tracked !== 'string' || tracked !== remote) return null;
  const merge = configValues(`branch.${branch}.merge`, root, git);
  if (!Array.isArray(merge) || merge.length !== 1) return null;
  const named = merge[0].replace(/^refs\/heads\//u, '');
  return readableBranch(named) ? named : null;
}

// Whether the checkout `cwd` holds uncommitted work: `{ dirty, applies }`. `dirty` is null when git did not answer, and
// `applies` false when there is no such folder, as a removed worktree leaves. `--no-optional-locks`, because this folder
// is another agent's live worktree: a plain `git status` may take the index lock to write refreshed stat data, and this
// report writes nothing (`lib/main-commits.mjs` reads the shared main checkout the same way).
// `--untracked-files=normal` and `--ignore-submodules=none` are given rather than left to the default:
// `status.showUntrackedFiles=no` and `submodule.<name>.ignore=all` are presentation settings, and either would answer
// "clean" for a checkout whose only work is files an agent has just written or a submodule it changed, which is the
// one kind of unlanded work this view exists to find.
function dirtyTree(cwd, git) {
  if (typeof cwd !== 'string' || !existsSync(cwd)) return { dirty: null, applies: false };
  const read = git(['--no-optional-locks', 'status', '--porcelain', '--untracked-files=normal', '--ignore-submodules=none'], cwd, READ);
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

// Which reads are the repository's own or one remote's, rather than one branch's: `push.default` and
// `remote.pushDefault` are repository-wide, and a remote's push refspec, its fetch mapping and its push URL are that
// remote's. The key is the whole command, never a part of it: the remote a push URL is asked for is the last argument,
// so a key built from the first few would hold one remote's URL under every remote's read.
function sharedKey(args) {
  const [first, second] = args;
  // The key a config read asks for is its last argument, after any flag such as `-z`.
  const asked = args[args.length - 1];
  const shared = (first === 'remote' && second === 'get-url')
    || (first === 'config' && (second === '--get' || second === '--get-all')
      && (asked === 'push.default' || asked === 'remote.pushDefault' || /^remote\..*\.(?:push|fetch)$/u.test(asked)));
  return shared ? args.join('\n') : null;
}

// `git`, with every read sharedKey names answered once for the whole reader. Each of those settings is read while a
// branch's destination is resolved, so a view that reconciles MAX_DISPATCHES dispatches spawned one `git config` per
// branch for answers that cannot differ between them — on the command a dispatcher runs before every redispatch. A run
// writes no configuration, and a reader lives for one view, so an answer held here is the answer every branch of that
// view gets, a read that failed included: an unread repository setting is unread for the run rather than retried per
// branch, which is the same conservative reading each branch would have had on its own.
function sharedReads(git) {
  const held = new Map();
  return (args, root, options) => {
    const key = sharedKey(args);
    if (key === null) return git(args, root, options);
    const at = `${root}\n${key}`;
    if (!held.has(at)) held.set(at, git(args, root, options));
    return held.get(at);
  };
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
export function branchReader(project, { git: asked = runGit, base } = {}) {
  const root = project.root;
  const git = sharedReads(asked);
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
    // A destination read short of either its repository or its ref leaves the branch unread; which of the two it was
    // decides `foreign` alone, just above.
    const unreadable = failedTree || Boolean(destination?.failed) || Boolean(destination?.refUnread);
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

// Where a branch pushes, and to which repository: `{ ref, repo, failed, refUnread }`. `ref` is the remote-tracking ref
// its push lands in, or null where there is none to compare. `repo` is that remote's own repository and `failed` says
// the repository itself could not be read; `refUnread` says the ref could not be settled, for any of the reasons
// destinationUnread names. **The two are apart on purpose**: a refspec, a fetch mapping or an unresolved landing branch
// hides the ref and not the repository, so such an artifact is still judged foreign or not from a repository that was
// read, while what it pushed stays unread.
function pushDestination(branch, root, git) {
  const name = pushRemote(branch, root, git);
  if (name === null) return { ref: null, repo: null, failed: true };
  const mapped = mapsItsOwnRefs(name, root, git);
  const fetched = mapped === false ? fetchesIntoItsOwn(name, root, git) : null;
  const landing = fetched === true ? pushBranch(branch, name, root, git) : null;
  const { repo, failed } = remoteRepository(name, root, git);
  // A refspec read that gave no answer, and a destination branch no configuration resolves, leave the ref unsettled
  // and reach `refUnread`, never `ref` alone: the repository was still read, so such an artifact is judged foreign or
  // not while what it pushed stays unread. `failed` is the repository's own read, which `remoteRepository` gives.
  return { ref: landing === null ? null : `refs/remotes/${name}/${landing}`, repo, failed, refUnread: destinationUnread({ mapped, fetched, landing }) };
}

// Which of a destination's reads leave it unread: a refspec read or a fetch-mapping read that gave no answer, a remote
// that maps its own push or fetch refs, and a landing branch no configuration resolves. Each of them means this view
// has no ref to count against, which is a read short rather than a branch with nothing pushed.
function destinationUnread({ mapped, fetched, landing }) {
  return mapped !== false || fetched !== true || landing === null;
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
  if (where.failed || where.refUnread || remote === null) return { pushed: null, unpushed: null, behind, foreign: false, failed: true };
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
