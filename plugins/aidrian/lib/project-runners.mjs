// The runner check of a project run: whether a self-hosted runner is online for each job of the base branch's CI
// workflows that a required check comes from. A run whose required checks wait on an offline runner stays queued for
// good, so no issue's pull request can merge. The preflight blocks on it, and every start halts on it
// (lib/project-preflight.mjs, lib/project-run-gate.mjs startPlace). It reads the workflow files at the base tip with git,
// through the forge facade's own reading of them (forgeCiFolder, forgeCiJobs, forgeCiJobReports), and the repository's
// runners through the forge (`runners`), one read, and a second only before a stop. Only a workflow that runs for a
// change a pull request waits on counts. A runner GitHub hosts is never checked, nor a job whose `runs-on` holds an
// expression, nor one whose name is expressions alone.
//
// It stops only on what it saw: the repository has its own runners with all of a job's labels, and every one of them is
// offline. The repository's list holds no runner of its organization or enterprise, so a label set no runner of the
// repository carries is not checked: the preflight notes it, and a start says nothing. A start reads the runners again
// REREAD_MS after a first reading that would stop it, so a runner's restart does not halt the run. A forge that cannot
// list the runners, as for a user who does not administer the repository, or during an outage, gives a note, never a
// stop, and so does a second read that fails.

import { forgeCiFolder, forgeCiJobReports, forgeCiJobs, forgeReadFailure } from './forges/index.mjs';
import { gateGit } from './git.mjs';

// How long a start waits before it reads the runners a second time, once the first read would stop the run.
export const REREAD_MS = 60_000;

// Whether a required check may come from `job` ({ id, name, matrix }): a check counts as required when its name contains an
// entry of `requiredChecks` (pr-checks.mjs computeVerdict), by the forge's naming of a job's checks.
export function requiredJob(job, requiredChecks) {
  return (requiredChecks ?? []).some((entry) => typeof entry === 'string' && entry !== '' && forgeCiJobReports(job, entry));
}

// The label sets that the jobs of the workflow files at commit `tip` of the repository at `root` ask a self-hosted runner
// for, from jobs a required check may come from, in a workflow that runs for a change: each { labels, jobs }, `jobs`
// naming each job and its file. None when git cannot list the folder, as when the commit has none.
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
      const need = needs.get(key) ?? { labels: job.labels, jobs: [] };
      need.jobs.push(`${JSON.stringify(job.name ?? job.id)} in ${file}`);
      needs.set(key, need);
    }
  }
  return [...needs.values()];
}

// Whether the labels `labels` hold every label of `wanted`, in any case.
const covers = (labels, wanted) => wanted.every((label) => labels.some((each) => each.toLowerCase() === label.toLowerCase()));
const asked = (need) => `${need.labels.join(',')}, which ${need.jobs.join(', ')} ${need.jobs.length > 1 ? 'ask' : 'asks'} for`;

// What the runner list `runners` shows of the needs `needs`: { offline, uncarried }, `offline` each { need, carrying }
// whose runners in the repository with all its labels are all offline, and `uncarried` the needs no runner there carries.
function reading(needs, runners) {
  const list = Array.isArray(runners) ? runners : [];
  const rows = needs.map((need) => ({ need, carrying: list.filter((runner) => covers(runner.labels, need.labels)) }));
  return {
    offline: rows.filter((row) => row.carrying.length && !row.carrying.some((runner) => runner.online)),
    uncarried: rows.filter((row) => !row.carrying.length).map((row) => row.need),
  };
}

// Why a forge read of the runners that threw `error` leaves `unchecked` unchecked: a note.
function failedNote(error, unchecked) {
  const { refused, reason } = forgeReadFailure(error);
  return refused
    ? `the forge does not show this user the repository's runners (${reason}), so ${unchecked} was not checked; the read needs a user who administers the repository`
    : `the forge could not list the repository's runners now (${reason}), so ${unchecked} was not checked; the next read asks again`;
}

// The stop for one need whose runners `carrying`, all of the repository's with its labels, are offline.
function offlineProblem({ need, carrying }) {
  const many = carrying.length > 1;
  return `no online runner for ${asked(need)}: the repository's ${many ? 'runners' : 'runner'} with those labels, ${carrying.map((runner) => runner.name).join(', ')}, ${many ? 'are' : 'is'} offline, so its checks would stay queued and no pull request of the run could merge, unless a runner outside the repository's list serves them; bring one online, or remove an offline runner the repository no longer uses`;
}

// The runner check of the repository `repository` ({ host, owner, name }) whose checkout is `root`, at the base tip
// `tip`, through the forge facade `facade`: { problem, notes, unchecked }. `problem` names each label set whose runners
// in the repository are all offline, or is null; `notes` says what a read that failed left unchecked; `unchecked` names
// each label set no runner of the repository carries, which the preflight notes. With `pause`, a first reading that
// would stop pauses REREAD_MS and reads the runners again, and stops only on a label set offline in both readings.
export function runnerCheck({ root, tip, facade, repository, requiredChecks, env = process.env, pause = null }) {
  const clear = { problem: null, notes: [], unchecked: [] };
  const needs = repository ? selfHostedNeeds({ root, tip, requiredChecks, env }) : [];
  if (!needs.length) return clear;
  const all = `whether a runner is online for ${needs.map(asked).join('; ')}`;
  if (typeof facade?.runners !== 'function') return { ...clear, notes: [`this forge offers no runner read, so ${all} was not checked`] };
  const read = () => {
    try {
      return { seen: reading(needs, facade.runners(`${repository.owner}/${repository.name}`, { host: repository.host })) };
    } catch (error) {
      return { error };
    }
  };
  let answer = read();
  let first = null;
  if (answer.error) return { ...clear, notes: [failedNote(answer.error, all)] };
  if (pause && answer.seen.offline.length) {
    pause(REREAD_MS);
    first = answer.seen.offline;
    answer = read();
    if (answer.error) return { ...clear, notes: [failedNote(answer.error, `whether a runner came back online for ${first.map((row) => asked(row.need)).join('; ')}, which the first read found offline,`)] };
  }
  const { uncarried } = answer.seen;
  const offline = answer.seen.offline.filter((row) => !first || first.some((each) => each.need === row.need));
  const unchecked = uncarried.map((need) => `no runner of the repository carries ${asked(need)}, so a runner outside the repository's list, as its organization's, may serve it, and whether one is online was not checked`);
  return { problem: offline.length ? offline.map(offlineProblem).join('; ') : null, notes: [], unchecked };
}
