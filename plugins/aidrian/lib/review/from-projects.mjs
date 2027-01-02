// A merge from another project (docs/review.md#a-merge-from-another-project): a project run's driver, held as a session
// no Human attends, merges a pull request of repository B while its run is pinned to repository A. The merge guard
// (rules/github/merge-review.mjs) and `aidrian pr auto-merge` (pr-auto-merge.mjs) both take it only when:
//   - the session is the current driver of a project run, by its driver mark (run-driver.mjs runDriver) and by custody
//     in the run's ledger (run-driver.mjs driverAfter), whose main checkout is the one its unattended hold names, and A
//     is that run's pinned repository, read from the run's ledger;
//   - B is on A's host, and B's default branch and the pull request's base, read from the forge, both list A in
//     `github.autoMerge.fromProjects`: the trust anchor is B's own config on the forge, which no file A's sessions write
//     grants. A's config never names B;
//   - B's default branch sets no `state.dir`, so B's review records are in B's default state folder, found from B's name
//     alone (project.mjs repositoryStateDir), in lower case or as GitHub spells it (recordsOf), never the session's own
//     state folder, which a confined session of A may write; that folder holds a record of the pull request, and the
//     other spelling's folder none. Every check of an unattended merge then runs against B, its review as
//     `aidrian pr auto-merge` decides it (pr-auto-merge.mjs reviewProblem), and B's policy files are regular files on
//     both branches (policyLinkProblem). The merge guard takes it only for a merge that names B's host in its own words
//     (merge-review.mjs readMerge `hostGiven`).
// No route for a session a Human attends: its merges are unchanged.

import { createHash } from 'node:crypto';

import { pluginRepository } from '../config-version.mjs';
import { remoteIdentity } from '../forges/index.mjs';
import { runGit, withoutLocation } from '../git.mjs';
import { entryKind, FILE_MODES, treeLookup } from '../pr-auto-merge-docs.mjs';
import { pinnedOf, readRun } from '../project-run.mjs';
import { normalizeRemote, repositoryStateDir } from '../project.mjs';
import { repoName } from '../remotes.mjs';
import { driverAfter, runDriver } from '../run-driver.mjs';
import { foreignRecords, recordFolders, recordNames } from './state.mjs';

// The repository a project run's driver `session` works in: { host, repo, run, home }, the run's pinned repository from
// its ledger, lower-cased `owner/name` on `host`, with the run's main checkout's project `home`; or null when `session`
// drives no run, is not the run's driver by custody now, as a driver that handed the run over is not, or its run's ledger
// cannot be read. runDriver alone only holds a session, so the route asks custody too. `options` are runDriver's, `env`
// and a test's `home`.
export function driverSource(session, options = {}) {
  let driver;
  try {
    driver = runDriver(session, options);
  } catch {
    return null;
  }
  if (!driver?.run || !driver.state || !driver.project) return null;
  let found;
  try {
    found = readRun(driver.state, driver.run);
  } catch {
    return null;
  }
  if (found.problem || driverAfter(found.init, found.rows).session !== session) return null;
  const pinned = found.init?.repository;
  const repo = typeof pinned?.owner === 'string' && typeof pinned.name === 'string' ? repoName(`${pinned.owner}/${pinned.name}`) : null;
  if (typeof pinned?.host !== 'string' || pinned.host === '' || repo === null) return null;
  return { host: pinned.host.toLowerCase(), repo, run: driver.run, home: driver.project };
}

// The merge from another project that a merge of repository `repo` (as the merge names it; null when it names none) on
// `host` makes, for a session no Human attends whose hold names the main checkout `home`: { source, repo, host, records,
// problem }, B lower-cased, its records (recordsOf) for pull request `pr`, and why they cannot be told (recordsOf), or
// null; or null when the merge is of the session's own repository, names none, or the session is no project run's
// driver of `home`. `source` is driverSource's answer, or a function that gives it; `spelled` B's name as GitHub spells
// it, or a function of { repo, host } that reads it, asked for every merge that names `pr`. A host other than A's is the
// caller's to refuse: the route keeps it as given.
export function fromProject({ repo, host = null, home, source, pr = null, spelled = null }) {
  const target = repo === null || repo === undefined ? null : repoName(repo);
  if (target === null) return null;
  let from = null;
  try {
    from = typeof source === 'function' ? source() : source;
  } catch {
    return null;
  }
  if (!from || !home || from.home?.root !== home.root) return null;
  const at = (host ?? from.host).toLowerCase();
  if (target === from.repo && at === from.host) return null;
  return { source: from, repo: target, host: at, ...recordsOf(at, target, pr, spelled) };
}

// Whether a records folder set (foreignRecords) holds a record file of pull request `pr`, by name alone: one of any
// repository, since a record of another repository of that number may hold entries owed on B (state.mjs owedElsewhere).
// { holds, problem }: a folder it cannot list whole (recordNames' `problem`, such as a permission error, a listing that
// failed partway, or one past its cap) may hold one, so it is a `problem`, never an empty folder.
function holdsRecord(records, pr) {
  let holds = false;
  for (const dir of recordFolders(records)) {
    const listed = recordNames(dir, pr);
    if (listed.problem) return { holds: true, problem: listed.problem };
    holds ||= listed.names.length > 0;
  }
  return { holds, problem: null };
}

// B's records (state.mjs foreignRecords), as { records, problem }: B's default state folder as a checkout whose origin
// names B in lower case keeps it, or the one a checkout whose origin spells B as GitHub does (`spelled`, fromProject's)
// keeps, whichever holds a record file of `pr`; the lower-case one when neither does. A checkout's state folder keeps its
// origin's case (project.mjs projectId), so a review run in a checkout cloned as GitHub spells B is found. Both folders
// are B's, by B's name alone; a checkout of B whose origin spells it a third way keeps its records where neither is looked
// for. `problem` refuses, failing closed, when both folders hold a record file of `pr`, since an older finished review in
// one may stand beside a review still owed in the other, when either folder cannot be listed whole, and when the
// lower-case folder holds one and GitHub's spelling cannot be read, since the other folder then cannot be looked in.
function recordsOf(host, repo, pr, spelled) {
  const lower = foreignRecords(repositoryStateDir(host, repo), repo);
  if (pr === null || pr === undefined) return { records: lower, problem: null };
  const first = holdsRecord(lower, pr);
  if (first.problem) return { records: lower, problem: first.problem };
  const own = first.holds;
  let name = null;
  try {
    name = typeof spelled === 'function' ? spelled({ repo, host }) : spelled;
  } catch {}
  if (typeof name !== 'string') {
    const unread = `${repo}'s name as GitHub spells it could not be read, so whether its other state folder also holds a review of #${pr} cannot be told; running the merge once more is safe`;
    return { records: lower, problem: own ? unread : null };
  }
  if (name === repo || repoName(name) !== repo) return { records: lower, problem: null };
  const github = foreignRecords(repositoryStateDir(host, name), repo);
  const second = holdsRecord(github, pr);
  if (second.problem) return { records: github, problem: second.problem };
  if (!second.holds) return { records: lower, problem: null };
  if (!own) return { records: github, problem: null };
  const both = `this machine holds review record files of #${pr} in both of ${repo}'s state folders (${lower.recordsAt.state} and ${github.recordsAt.state}), ` +
    'one a checkout of each spelling of its origin keeps, so which review stands cannot be told, and the merge waits for the Human';
  return { records: lower, problem: both };
}

// B's `owner/name` as the forge's address `url` of one of its pull requests spells it, or null.
export function githubSpelling(url) {
  const match = typeof url === 'string' ? /^https:\/\/[^/]+\/([^/]+\/[^/]+)\/pull\/\d+$/u.exec(url) : null;
  return match ? match[1] : null;
}

// Whether B is the plugin's own repository, the one its manifest names (`repository`), whose release script a merge from
// another project never merges: B's host and `owner/name` against the manifest's, each as repoName reads it, so the case
// either is written in changes nothing. False when the manifest names none.
export function isPluginTarget({ host, repo }, repository = pluginRepository()) {
  if (typeof repository !== 'string' || repository === '') return false;
  const named = repoName(repository);
  return named !== null && named === repoName(repo) && normalizeRemote(repository).split('/')[0] === String(host).toLowerCase();
}

// The `github.autoMerge.fromProjects` entry that lists repository `repo` (`owner/name`) on `host` without its name:
// `sha256:` and the SHA-256, in lower-case hex, of its lower-cased `host/owner/name`. A public repository lists a private
// one so, since a plain entry would publish its name. The hash hides a name nobody guesses, not one a reader can.
export function projectHash(host, repo) {
  return `sha256:${createHash('sha256').update(`${String(host).toLowerCase()}/${String(repo).toLowerCase()}`).digest('hex')}`;
}

// The hashed `fromProjects` entry for the repository of the checkout at `cwd`, as a project run started there pins it (project-run.mjs
// pinnedRepository, from origin's URL as git config holds it) and driverSource reads it back: `aidrian pr project-hash`.
// It hashes the value pinnedRepository reads, the effective one across git's config scopes, includes followed, and only
// when that value comes from the checkout's own config: null outside a working tree, such as in a `.git` folder or a
// bare repository, when the user's, the system's, or the environment's config sets or overrides origin, since that is
// no checkout's origin, and when origin is no network remote, such as a folder on disk, whose path pinnedOf would read
// as an `owner/name` on github.com. The checkout's own config is its `.git/config` and, with worktree config on, its
// `config.worktree`. Both reads are of the folder `cwd` alone, with git's location variables such as GIT_DIR dropped
// from `env`, as `aidrian project` drops them, so no variable points them at another repository.
export function projectEntry(cwd, env = process.env) {
  const options = { env: withoutLocation(env) };
  // A linked worktree may hold an origin of its own, in its config.worktree, which a run started there refuses when it
  // differs from the main checkout's: only the main checkout, whose git folder is the common one, answers.
  const tree = runGit(['rev-parse', '--path-format=absolute', '--is-inside-work-tree', '--git-dir', '--git-common-dir'], cwd, options);
  const [inside, gitDir, commonDir] = tree.status === 0 ? tree.stdout.split('\n') : [];
  if (inside !== 'true' || !gitDir || gitDir !== commonDir) return null;
  const origin = runGit(['config', '--show-scope', '--get', 'remote.origin.url'], cwd, options);
  // `<scope>\t<value>\n`: the value may hold a tab of its own, so the scope ends at the first one.
  const line = origin.status === 0 ? origin.stdout.replace(/\n$/u, '') : '';
  const tab = line.indexOf('\t');
  const [scope, url] = tab < 0 ? [null, null] : [line.slice(0, tab), line.slice(tab + 1)];
  if (!['local', 'worktree'].includes(scope) || remoteIdentity(url) === null) return null;
  const pinned = pinnedOf(url);
  const repo = pinned ? repoName(`${pinned.owner}/${pinned.name}`) : null;
  return repo === null ? null : projectHash(pinned.host, repo);
}

// `aidrian pr project-hash`: prints projectEntry for the folder `cwd`, exit 0, or why it cannot, exit 1.
export function runProjectHash(args, cwd = process.cwd(), env = process.env) {
  if (args.length) {
    console.error('usage: aidrian pr project-hash\n\nproject-hash takes no arguments: it prints the entry for the checkout it runs in');
    return 1;
  }
  const entry = projectEntry(cwd, env);
  if (entry === null) {
    console.error('aidrian pr project-hash: this folder is no main checkout whose own config sets origin to a repository on a forge, so no entry lists it; run it in the main checkout of the repository to list, not a linked worktree');
    return 1;
  }
  console.log(entry);
  return 0;
}

// Whether a `fromProjects` entry `each` lists the run's repository `source` ({ host, repo }, driverSource's): a hashed
// entry by projectHash of its host and name, a plain one by its `owner/name`, on B's host, which fromProjectsProblem
// has already held to the run's.
const listsSource = (each, source) => (typeof each === 'string' && each.startsWith('sha256:') ? each === projectHash(source.host, source.repo) : repoName(each) === source.repo);

// Why B's team, read from the forge as `policies` (pr-auto-merge.mjs branchPolicies or trailPolicies), does not let the
// project runs of `from.source` merge in it, or null: B on another host than A, A missing from
// `github.autoMerge.fromProjects` on the default branch or on the base `base` (null: the default branch), by name or by
// its hash (projectHash), or a `state.dir` on the default branch, which moves B's records out of the folder the route reads.
export const fromProjectsProblem = (policies, base, from) => fromProjectsProblems(policies, base, from).next().value ?? null;

// Each of those refusals, in that order. A config.json that does not parse (branchPolicies' `unread`) reads as the
// defaults, whose list is empty: the failed read comes before the list's refusal, and a branch whose config did not
// parse (`unreadOn`) is left out of that refusal, since its team refused nothing. The failed read refuses it alone.
export function* fromProjectsProblems({ main, policy, basePolicy, unread = null, unreadOn = [] }, base, from) {
  const { source, repo, host } = from;
  if (host !== source.host) yield `it is a pull request of ${host}, and this project run's repository ${source.repo} is on ${source.host}: a merge from another project stays on its run's host`;
  if (unread) yield `${repo}'s github.autoMerge.fromProjects could not be read (${unread}), so this project run of ${source.repo} may not merge in it`;
  const lists = (config) => (Array.isArray(config?.github?.autoMerge?.fromProjects) ? config.github.autoMerge.fromProjects : []);
  const read = [[main, policy], [base ?? main, basePolicy]].filter(([name]) => !unreadOn.includes(name));
  const missing = [...new Set(read.filter(([, config]) => !lists(config).some((each) => listsSource(each, source))).map(([name]) => name))];
  if (missing.length) {
    yield `${repo} does not list ${source.repo} in github.autoMerge.fromProjects on ${missing.join(' and ')}, by name or as ${projectHash(source.host, source.repo)}, so this project run of ${source.repo} may not merge in it; only that list, on ${repo}'s own branches, grants it`;
  }
  if (policy?.state?.dir) yield `${repo} sets state.dir on ${main}, so this machine's review record of it is not in the state folder its name gives, and a merge from another project reads it nowhere else`;
}

// The git blob id of `text`, as a tree entry names the file that holds it.
const blobId = (text) => createHash('sha1').update(`blob ${Buffer.byteLength(text)}\0`).update(text).digest('hex');

// Why a file B's policy was read from is not, on one of the two branches that decide it, a regular file holding the text
// that read gave, or null. Each read of `texts` (pr-auto-merge.mjs branchPolicies or trailPolicies: { branch, file,
// text }, the pointer and the config.json it located) on the default branch `main` and the base `base` (null: the default
// branch) is looked up in that branch's git tree, one folder at a time through `tree(sha)` (pr-auto-merge-docs.mjs
// treeLookup), where a link has its own mode and is never followed. The forge's file read follows a link inside the
// repository, so a config kept behind one would let a pull request change the file that supplies `fromProjects` by a path
// the paths check does not hold. The entry must be a regular file whose blob is exactly the text read, which binds the
// mode to the content at one commit: a branch that moved between the two reads, changing either, refuses. A file the
// read found absent must be absent from the tree too. A link or submodule on the way to it, any mode but a regular
// file's, a branch with no read, and a tree that cannot tell refuse.
export function policyLinkProblem(tree, { main, texts }, base, repo) {
  if (!Array.isArray(texts)) return `which files ${repo}'s policy was read from cannot be told, and a merge from another project reads its list only from regular files`;
  for (const branch of [...new Set([main, base ?? main])]) {
    const reads = texts.filter((each) => each.branch === branch);
    if (!reads.length) return `${repo}'s policy on ${branch} was not read, so the files that hold it cannot be checked`;
    const lookup = treeLookup(branch, tree);
    for (const { file, text } of reads) {
      const named = JSON.stringify(file);
      const { unread, above, entry } = lookup(file);
      if (unread) return `whether ${named} is a regular file on ${repo} ${branch} cannot be told (${unread}), and a merge from another project reads its list from it`;
      if (above) return `${JSON.stringify(above)} on ${repo} ${branch}, on the path to ${named}, is ${entryKind(entry)}, not a folder, and a merge from another project reads its list only from regular files`;
      if (entry && !FILE_MODES.has(entry.mode)) return `${named} on ${repo} ${branch} is ${entryKind(entry)}, not a regular file, and a merge from another project reads its list only from regular files`;
      const moved = text === null ? Boolean(entry) : !entry || entry.sha !== blobId(text);
      if (moved) return `${named} on ${repo} ${branch} changed between the read of its text and the read of its tree, so the list read is not the one the branch holds: running the merge once more is safe`;
    }
  }
  return null;
}

// The deny when B's state folder holds no review record of the pull request: a merge from another project rests on B's
// own review, which the session's folder can neither give nor stand in for. Its folder is found from B's name alone, in
// lower case or as GitHub spells it (recordsOf), so the deny names the origin a checkout of B needs.
export const noForeignRecord = (pr, from) => `this machine holds no review record of ${from.repo}#${pr} in its state folder ` +
  `(${from.records.recordsAt.state}), and a merge from another project rests on ${from.repo}'s own review: run its review from a checkout of ${from.repo} ` +
  'first, whose origin names it in lower case or as GitHub spells it, the two folders this route reads';
