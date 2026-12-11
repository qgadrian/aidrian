// The runner check of a project run: whether a self-hosted runner is online for each job of the base branch's CI
// workflows that a required check comes from. A run whose required checks wait on an offline runner stays queued for
// good, so no issue's pull request can merge. The preflight blocks on it, and every start halts on it
// (lib/project-preflight.mjs, lib/project-run-gate.mjs startPlace). It reads the workflow files at the base tip with git,
// through the forge facade's own reading of them (forgeCiFolder, forgeCiJobs), and the repository's runners through the
// forge (`runners`). A runner GitHub hosts is never checked, nor a job whose `runs-on` holds an expression. A forge that
// cannot list the runners, as for a user who does not administer the repository, or during an outage, gives a note,
// never a block; so does a label set no runner of the repository carries, which one of its organization may serve.

import { forgeCiFolder, forgeCiJobs } from './forges/index.mjs';
import { gateGit } from './git.mjs';

const EXPRESSION = /\$\{\{[\s\S]*?\}\}/gu;
const escaped = (text) => text.replace(/[\\^$.*+?()[\]{}|]/gu, '\\$&');

// Whether the check name `name`, whose expressions the forge fills in, may contain `entry`: a part of it between
// expressions does, or the whole name, each expression read as any text, is `entry`.
function mayContain(name, entry) {
  const parts = name.split(EXPRESSION);
  if (parts.some((part) => part.includes(entry))) return true;
  return parts.length > 1 && new RegExp(`^${parts.map(escaped).join('[\\s\\S]*')}$`, 'u').test(entry);
}

// Whether a required check may come from `job` ({ id, name }): a check counts as required when its name contains an
// entry of `requiredChecks` (pr-checks.mjs computeVerdict). A job with no name reports its id, and with a matrix its id
// and the matrix values in brackets.
export function requiredJob(job, requiredChecks) {
  const names = job.name ? [job.name] : [job.id, `${job.id} (\${{ matrix }})`];
  return (requiredChecks ?? []).some((entry) => typeof entry === 'string' && entry !== '' && names.some((name) => mayContain(name, entry)));
}

// The label sets that the jobs of the workflow files at commit `tip` of the repository at `root` ask a self-hosted runner
// for, from jobs a required check may come from: each { labels, jobs }, `jobs` naming each job and its file. None
// when git cannot list the folder, as when the commit has none.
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
      if (!job.selfHosted || !requiredJob(job, requiredChecks)) continue;
      const key = [...new Set(job.labels.map((label) => label.toLowerCase()))].sort().join(',');
      const need = needs.get(key) ?? { labels: job.labels, jobs: [] };
      need.jobs.push(`${JSON.stringify(job.name ?? job.id)} in ${file}`);
      needs.set(key, need);
    }
  }
  return [...needs.values()];
}

// The runner check of the repository `repository` ({ host, owner, name }) whose checkout is `root`, at the base tip
// `tip`, through the forge facade `facade`: { problem, notes }. `problem` names each label set whose runners in the
// repository are all offline, or is null; `notes` says what was not checked, and why.
export function runnerCheck({ root, tip, facade, repository, requiredChecks, env = process.env }) {
  const needs = repository ? selfHostedNeeds({ root, tip, requiredChecks, env }) : [];
  if (!needs.length) return { problem: null, notes: [] };
  const asked = (need) => `${need.labels.join(',')}, which ${need.jobs.join(', ')} ${need.jobs.length > 1 ? 'ask' : 'asks'} for`;
  const all = needs.map(asked).join('; ');
  if (typeof facade?.runners !== 'function') return { problem: null, notes: [`this forge offers no runner read, so whether a runner is online for ${all} was not checked`] };
  let runners;
  try {
    runners = facade.runners(`${repository.owner}/${repository.name}`, { host: repository.host });
  } catch (error) {
    return { problem: null, notes: [`the forge cannot list the repository's runners (${String(error?.message ?? error).split('\n')[0]}), so whether a runner is online for ${all} was not checked; the read needs a user who administers the repository`] };
  }
  const problems = [];
  const notes = [];
  for (const need of needs) {
    const wanted = need.labels.map((label) => label.toLowerCase());
    const carrying = (Array.isArray(runners) ? runners : []).filter((runner) => wanted.every((label) => runner.labels.some((each) => each.toLowerCase() === label)));
    if (!carrying.length) notes.push(`no runner of the repository carries ${asked(need)}, so a runner of its organization serves it or none does, and whether one is online was not checked`);
    else if (!carrying.some((runner) => runner.online)) {
      problems.push(`no online runner for ${asked(need)}: the repository's ${carrying.length > 1 ? 'runners' : 'runner'} with those labels, ${carrying.map((runner) => runner.name).join(', ')}, ${carrying.length > 1 ? 'are' : 'is'} offline, so its checks would stay queued and no pull request of the run could merge; bring one online`);
    }
  }
  return { problem: problems.length ? problems.join('; ') : null, notes };
}
