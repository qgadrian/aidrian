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
//     state folder, which a confined session of A may write; that folder holds a record of the pull request. Every check
//     of an unattended merge then runs against B.
// No route for a session a Human attends: its merges are unchanged.

import { pluginRepository } from '../config-version.mjs';
import { readRun } from '../project-run.mjs';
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
// `host` makes, for a session no Human attends whose hold names the main checkout `home`: { source, repo, host, records },
// B lower-cased and its records (recordsOf) for pull request `pr`; or null when the merge is of the session's own
// repository, names none, or the session is no project run's driver of `home`. `source` is driverSource's answer, or a
// function that gives it; `spelled` B's name as GitHub spells it, or a function of { repo, host } that reads it, asked
// only when B's lower-case folder holds no record of `pr`. A host other than A's is the caller's to refuse: the route
// keeps it as given.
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
  return { source: from, repo: target, host: at, records: recordsOf(at, target, pr, spelled) };
}

// Whether a records folder set (foreignRecords) holds a record file of pull request `pr`, by name alone.
const holds = (records, pr) => recordFolders(records).some((dir) => recordNames(dir, pr).names.length > 0);

// B's records (state.mjs foreignRecords): B's default state folder as a checkout whose origin names B in lower case keeps
// it; or, when that folder holds no record of `pr` and the one a checkout whose origin spells B as GitHub does
// (`spelled`, fromProject's) holds one, that folder. A checkout's state folder keeps its origin's case
// (project.mjs projectId), so a review run in a checkout cloned as GitHub spells B is found. Both folders are B's, by
// B's name alone; a checkout of B whose origin spells it a third way keeps its records where neither is looked for.
function recordsOf(host, repo, pr, spelled) {
  const lower = foreignRecords(repositoryStateDir(host, repo), repo);
  if (pr === null || pr === undefined || holds(lower, pr)) return lower;
  let name = null;
  try {
    name = typeof spelled === 'function' ? spelled({ repo, host }) : spelled;
  } catch {}
  if (typeof name !== 'string' || name === repo || repoName(name) !== repo) return lower;
  const github = foreignRecords(repositoryStateDir(host, name), repo);
  return holds(github, pr) ? github : lower;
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

// Why B's team, read from the forge as `policies` (pr-auto-merge.mjs branchPolicies or trailPolicies), does not let the
// project runs of `from.source` merge in it, or null: B on another host than A, A missing from
// `github.autoMerge.fromProjects` on the default branch or on the base `base` (null: the default branch), or a
// `state.dir` on the default branch, which moves B's records out of the folder the route reads.
export function fromProjectsProblem({ main, policy, basePolicy }, base, from) {
  const { source, repo, host } = from;
  if (host !== source.host) return `it is a pull request of ${host}, and this project run's repository ${source.repo} is on ${source.host}: a merge from another project stays on its run's host`;
  const lists = (config) => (Array.isArray(config?.github?.autoMerge?.fromProjects) ? config.github.autoMerge.fromProjects : []);
  const missing = [...new Set([[main, policy], [base ?? main, basePolicy]].filter(([, config]) => !lists(config).some((each) => repoName(each) === source.repo)).map(([name]) => name))];
  if (missing.length) {
    return `${repo} does not list ${source.repo} in github.autoMerge.fromProjects on ${missing.join(' and ')}, so this project run of ${source.repo} may not merge in it; only that list, on ${repo}'s own branches, grants it`;
  }
  if (policy?.state?.dir) return `${repo} sets state.dir on ${main}, so this machine's review record of it is not in the state folder its name gives, and a merge from another project reads it nowhere else`;
  return null;
}

// The deny when B's state folder holds no review record of the pull request: a merge from another project rests on B's
// own review, which the session's folder can neither give nor stand in for. Its folder is found from B's name alone, in
// lower case or as GitHub spells it (recordsOf), so the deny names the origin a checkout of B needs.
export const noForeignRecord = (pr, from) => `this machine holds no review record of ${from.repo}#${pr} in its state folder ` +
  `(${from.records.recordsAt.state}), and a merge from another project rests on ${from.repo}'s own review: run its review from a checkout of ${from.repo} ` +
  'first, whose origin names it in lower case or as GitHub spells it, the two folders this route reads';
