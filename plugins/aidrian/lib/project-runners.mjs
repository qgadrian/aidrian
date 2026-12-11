// The runner check of a project run: whether a self-hosted runner is online for each job of the base branch's CI
// workflows that a required check comes from. A run whose required checks wait on an offline runner stays queued for
// good, so no issue's pull request can merge. The preflight blocks on it, and every start halts on it
// (lib/project-preflight.mjs, lib/project-run-gate.mjs startPlace). It reads the workflow files at the base tip with git,
// through the forge facade's own reading of them (forgeCiFolder, forgeCiJobs, forgeCiJobReports), and the repository's
// runners and queued jobs through the forge (`runners`, `queuedJobs`). Only a workflow that runs for a change a pull
// request waits on counts. A runner GitHub hosts is never checked, nor a job whose `runs-on` holds an expression, nor one
// whose name is expressions alone.
//
// The repository's list holds no runner of its organization, so for a repository an organization owns, no online
// runner of its own is a note, never a stop, until a job that asks for those labels has waited queued over
// QUEUED_LONG_MS; for one a personal account owns, which no other runner serves, it is a stop at once. A start reads the
// runners again REREAD_MS after a stop, so a runner's restart does not halt the run. A forge that cannot list the
// runners, as for a user who does not administer the repository, or during an outage, gives a note, never a stop.

import { forgeCiFolder, forgeCiJobReports, forgeCiJobs, forgeReadFailure } from './forges/index.mjs';
import { gateGit } from './git.mjs';

// How long a job may wait queued, while no runner of the repository with its labels is online, before the check reads
// it as served by no runner of the organization either.
export const QUEUED_LONG_MS = 30 * 60_000;
// How long a start waits before it reads the runners a second time, once the first read would stop the run.
export const REREAD_MS = 60_000;

// Whether a required check may come from `job` ({ id, name }): a check counts as required when its name contains an
// entry of `requiredChecks` (pr-checks.mjs computeVerdict), by the forge's naming of a job's checks.
export function requiredJob(job, requiredChecks) {
  return (requiredChecks ?? []).some((entry) => typeof entry === 'string' && entry !== '' && forgeCiJobReports(job, entry));
}

// The label sets that the jobs of the workflow files at commit `tip` of the repository at `root` ask a self-hosted runner
// for, from jobs a required check may come from, in a workflow that runs for a change: each { labels, jobs, files },
// `jobs` naming each job and its file, and `files` the file names. None when git cannot list the folder, as when the
// commit has none.
export function selfHostedNeeds({ root, tip, requiredChecks, env = process.env }) {
  if (typeof tip !== 'string' || tip === '' || !Array.isArray(requiredChecks) || !requiredChecks.length) return [];
  const folder = forgeCiFolder();
  const listed = gateGit(['ls-tree', '-z', '--name-only', `${tip}:${folder}`], root, { env });
  if (listed.status !== 0) return [];
  const needs = new Map();
  for (const file of String(listed.stdout ?? '').split('\0').filter((name) => /\.ya?ml$/u.test(name)).sort()) {
    const shown = gateGit(['cat-file', 'blob', `${tip}:${folder}/${file}`], root, { env });
    if (shown.status !== 0) continue;
    for (const job of forgeCiJobs(shown.stdout)) {
      if (!job.onChange || !job.selfHosted || !requiredJob(job, requiredChecks)) continue;
      const key = [...new Set(job.labels.map((label) => label.toLowerCase()))].sort().join(',');
      const need = needs.get(key) ?? { labels: job.labels, jobs: [], files: [] };
      need.jobs.push(`${JSON.stringify(job.name ?? job.id)} in ${file}`);
      if (!need.files.includes(file)) need.files.push(file);
      needs.set(key, need);
    }
  }
  return [...needs.values()];
}

// Whether the labels `labels` hold every label of `wanted`, in any case.
const covers = (labels, wanted) => wanted.every((label) => labels.some((each) => each.toLowerCase() === label.toLowerCase()));

// Each need of `needs` that no online runner of the list `runners` serves: { need, carrying }, `carrying` the runners
// with all its labels, every one of them offline.
function unserved(needs, runners) {
  const list = Array.isArray(runners) ? runners : [];
  return needs.map((need) => ({ need, carrying: list.filter((runner) => covers(runner.labels, need.labels)) }))
    .filter((entry) => !entry.carrying.some((runner) => runner.online));
}

const asked = (need) => `${need.labels.join(',')}, which ${need.jobs.join(', ')} ${need.jobs.length > 1 ? 'ask' : 'asks'} for`;
function offline({ carrying }) {
  if (!carrying.length) return 'no runner of the repository carries them';
  const many = carrying.length > 1;
  return `the repository's ${many ? 'runners' : 'runner'} with those labels, ${carrying.map((runner) => runner.name).join(', ')}, ${many ? 'are' : 'is'} offline`;
}
const fix = ({ carrying }) => (carrying.length ? 'bring one online, or remove an offline runner the repository no longer uses' : 'register a runner with those labels');

// Why a forge read of `what` that threw `error` leaves `unchecked` unchecked: a note.
function failedNote(error, what, unchecked) {
  const { refused, reason } = forgeReadFailure(error);
  return refused
    ? `the forge does not show this user the repository's ${what} (${reason}), so ${unchecked} was not checked; the read needs a user who administers the repository`
    : `the forge could not list the repository's ${what} now (${reason}), so ${unchecked} was not checked; the next read asks again`;
}

// The jobs of the files of the entries `left` that have waited queued since before `now` less QUEUED_LONG_MS, through
// the forge facade `facade`: { jobs, note }, `note` why none could be read, or null.
function longQueued({ facade, repo, host, left, now }) {
  const labels = left.map((entry) => entry.need.labels.join(',')).join('; ');
  const unchecked = `whether a job waits queued on a runner for ${labels}`;
  if (typeof facade.queuedJobs !== 'function') return { jobs: [], note: `this forge offers no queued-job read, so ${unchecked} was not checked` };
  try {
    const files = [...new Set(left.flatMap((entry) => entry.need.files))];
    const jobs = facade.queuedJobs(repo, { host, files, before: now - QUEUED_LONG_MS });
    return { jobs: Array.isArray(jobs) ? jobs : [], note: null };
  } catch (error) {
    return { jobs: [], note: failedNote(error, 'queued jobs', unchecked) };
  }
}

// The runner check of the repository `repository` ({ host, owner, name }) whose checkout is `root`, at the base tip
// `tip`, through the forge facade `facade`, at the time `now`: { problem, notes }. `problem` names each label set no
// runner can serve, or is null; `notes` says what was not checked, and why. With `pause`, a check that would stop pauses
// REREAD_MS and reads the runners again, and stops only on what is still offline then.
export function runnerCheck({ root, tip, facade, repository, requiredChecks, env = process.env, now = Date.now(), pause = null }) {
  const needs = repository ? selfHostedNeeds({ root, tip, requiredChecks, env }) : [];
  if (!needs.length) return { problem: null, notes: [] };
  const all = `whether a runner is online for ${needs.map(asked).join('; ')}`;
  if (typeof facade?.runners !== 'function') return { problem: null, notes: [`this forge offers no runner read, so ${all} was not checked`] };
  const repo = `${repository.owner}/${repository.name}`;
  const read = () => {
    try {
      return { list: facade.runners(repo, { host: repository.host }) };
    } catch (error) {
      return { error };
    }
  };
  const first = read();
  if (first.error) return { problem: null, notes: [failedNote(first.error, 'runners', all)] };
  let left = unserved(needs, first.list?.runners);
  if (!left.length) return { problem: null, notes: [] };
  // Only a repository a personal account owns is known to have no runner but its own.
  const shared = first.list?.shared !== false;
  const waiting = shared ? longQueued({ facade, repo, host: repository.host, left, now }) : { jobs: [], note: null };
  const waitedOn = ({ need }) => waiting.jobs.find((job) => covers(job.labels ?? [], need.labels)) ?? null;
  const stuck = (entry) => !shared || waitedOn(entry) !== null;
  if (pause && left.some(stuck)) {
    pause(REREAD_MS);
    const again = read();
    if (!again.error) left = unserved(needs, again.list?.runners);
  }
  const problems = left.filter(stuck).map((entry) => {
    const job = waitedOn(entry);
    const cause = job
      ? `a job that asks for them has waited queued since ${job.since} in ${job.file}, so no runner of its organization serves it either`
      : 'a repository a personal account owns has no runner of an organization to serve it';
    return `no online runner for ${asked(entry.need)}: ${offline(entry)}, and ${cause}, so its checks would stay queued and no pull request of the run could merge; ${fix(entry)}`;
  });
  const notes = left.filter((entry) => !stuck(entry)).map((entry) => `no online runner of the repository for ${asked(entry.need)}: ${offline(entry)}; a runner of its organization may serve it, so the run stops on it only once a job that asks for those labels waits queued over ${QUEUED_LONG_MS / 60_000} minutes; if none serves it, ${fix(entry)}`);
  return { problem: problems.length ? problems.join('; ') : null, notes: [...(waiting.note ? [waiting.note] : []), ...notes] };
}
