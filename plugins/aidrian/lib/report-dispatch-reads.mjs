// The three readers `aidrian report dispatches` reconciles a dispatch's artifacts with: the session's pull request
// ledger, git, and the forge (lib/report-dispatches.mjs holds the join and the view's text). Each one answers null for
// a read that failed, never an empty value, so the view says which read it has none from rather than reporting a branch
// as pushed or a pull request as ready from a read that never happened.

import { existsSync } from 'node:fs';

import { baseBranchTip } from './config-committed.mjs';
import { GIT_TIMEOUT_MS, runGit } from './git.mjs';
import { projectCheckouts } from './project.mjs';
import { existingSessionFolder } from './session-folder.mjs';
import { readableBranch } from './report-dispatches.mjs';
import { readLedger } from './session-prs.mjs';

// What one call of this view gives git and the forge. A view is a reader: a call past its limit is stopped and the read
// it belongs to answers null, rather than holding the command.
const READ = Object.freeze({ timeout: GIT_TIMEOUT_MS, killSignal: 'SIGKILL' });

// `(sessionId) => rows | null`: the pull request ledger of a session folder under `state`, as the snapshot reads another
// session's (lib/session-links.mjs), or null when the folder or the file is refused. A session with no folder yet has
// written no row, which is an empty ledger and no failure.
export function ledgerReader(project, state) {
  const checkouts = projectCheckouts(project);
  return (sessionId) => {
    if (state === null || !Array.isArray(checkouts)) return null;
    const { folder, refused } = existingSessionFolder(state, sessionId, { checkouts });
    if (folder === null) return refused ? null : [];
    return readLedger(folder);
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

// Whether the checkout `cwd` holds uncommitted work: true, false, or null when there is no such folder or git did not
// answer. The folder is the one the ledger row recorded, which a removed worktree no longer has.
function dirtyTree(cwd, git) {
  if (typeof cwd !== 'string' || !existsSync(cwd)) return null;
  const read = git(['status', '--porcelain'], cwd, READ);
  return read.status === 0 ? read.stdout.trim() !== '' : null;
}

// `({ branch, cwd }) => facts | null`: what became of one branch a dispatch pushed, read in the project's own checkout,
// since every checkout of a repository shares its refs. `local` says this checkout still has a branch of that name, as
// a merged and cleaned-up one no longer does, `pushed` says origin has one, `unpushed` how many commits of it the
// remote does not have, `dirty` whether the worktree the dispatch worked in holds uncommitted work, `behind` how far
// the branch is behind the base branch, and `worktree` that folder while it is there.
// Null for a branch git would refuse, so no ledger row reaches git as an argument.
export function branchReader(project, { git = runGit, base } = {}) {
  const root = project.root;
  // The base branch as a commit, from names a working copy cannot set (lib/config-committed.mjs); null when git could
  // not read one, which leaves `behind` unread rather than counted against this checkout's own `main`.
  base ??= baseBranchTip(root, () => READ);
  return ({ branch, cwd }) => {
    if (!readableBranch(branch)) return null;
    const head = `refs/heads/${branch}`;
    const remote = `refs/remotes/origin/${branch}`;
    const pushed = hasRef(remote, root, git);
    const local = hasRef(head, root, git);
    if (local !== true) return { local, pushed, unpushed: null, dirty: null, behind: null, worktree: null, failed: local === null || pushed === null };
    // With no remote branch of that name, every commit the branch holds past the base is unpushed.
    const range = pushed === true ? `${remote}..${head}` : base && `${base}..${head}`;
    return {
      local,
      pushed,
      unpushed: pushed === null || !range ? null : countCommits(range, root, git),
      dirty: dirtyTree(cwd, git),
      behind: base ? countCommits(`${head}..${base}`, root, git) : null,
      worktree: typeof cwd === 'string' && existsSync(cwd) ? cwd : null,
      failed: pushed === null,
    };
  };
}

// `(refs) => rows`: the forge's row per pull request the dispatches named, in the order asked, with null for each one
// the forge did not answer for. One call for them all (changesState); a call that throws answers null for every ref, so
// the view says the forge could not be read.
export function changesReader(forge) {
  return (refs) => {
    try {
      return forge.changesState(refs);
    } catch {
      return refs.map(() => null);
    }
  };
}
