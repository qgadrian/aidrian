// The reads behind `aidrian pr expectation` and the merge gate's use of it (lib/check-expectation.mjs holds the
// judgement, which this file hands its answers to, and says what the check proves). Everything here is git and `gh`
// reads: the workflow files and the proof tests at one ref through git, and, for corroboration alone, the contexts the
// forge itself requires and the check names the last merged heads reported. No model call, and nothing read here can
// refuse a merge by itself: the judgement does that, over what the reads returned.

import { DEAD_NAME_HEADS, expectationReport, formatExpectation, workflowFolder } from './check-expectation.mjs';
import { forgeCiJobs, forgeFor, remoteIdentity, servedRepository } from './forges/index.mjs';
import { gateGit } from './git.mjs';

const WORKFLOW_FILE = /\.ya?ml$/u;
// A file of this project's tests, whichever runner it uses: one under a test folder, or named for a test.
const TEST_FILE = /(?:^|\/)(?:tests?|spec)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/u;
// How many files that name a workflow file are read for the aggregator proof, newest listing order first.
const MAX_PROOFS = 20;
// A file that declares jobs: a text whose jobs this reading finds none of is a text it could not parse.
const DECLARES_JOBS = /^jobs\s*:\s*$/mu;

// Every job of the workflow files at `ref`, each with its `file`, and why they cannot be read: { jobs, readProblem }. A
// folder git cannot list, a file it cannot show, and a file that declares jobs this reading finds none of all refuse:
// the check may not credit a list against workflow files it has not read.
export function readWorkflowJobs({ root, ref, git = gateGit, env = process.env } = {}) {
  const folder = workflowFolder();
  if (git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], root, { env }).status !== 0) {
    return { jobs: [], readProblem: `git has no commit ${ref}, so this check cannot read the workflow files that produce the checks` };
  }
  const listed = git(['ls-tree', '-z', '--name-only', `${ref}:${folder}`], root, { env });
  const names = listed.status === 0 ? String(listed.stdout ?? '').split('\0').filter((name) => WORKFLOW_FILE.test(name)).sort() : [];
  // A repository with no workflow folder produces its checks somewhere else, which is no fault of the list: the folder
  // is absent, not unreadable, and only a dead name would show it. A folder that exists and holds no readable file refuses.
  if (!names.length) return { jobs: [], readProblem: null, absent: `${folder} is not at ${ref}, so no check here comes from a workflow of this repository` };
  const jobs = [];
  for (const name of names) {
    const file = `${folder}/${name}`;
    const shown = git(['cat-file', 'blob', `${ref}:${file}`], root, { env });
    if (shown.status !== 0) return { jobs: [], readProblem: `could not read ${file} at ${ref} with git: this check cannot say which checks run` };
    const read = forgeCiJobs(shown.stdout).map((job) => ({ ...job, file }));
    if (!read.length && DECLARES_JOBS.test(String(shown.stdout ?? ''))) return { jobs: [], readProblem: `${file} declares jobs this check cannot read, so it would credit a list it could not check` };
    jobs.push(...read);
  }
  return { jobs, readProblem: null };
}

// The texts of this project's test files that name one of the workflow files `files`, at `ref`: the aggregator proof is
// a test that holds a record list to the job matrices, and only a file that names the workflow can be one. It greps for
// the name rather than reading every test file, so the read stays a handful of calls.
export function readProofTexts({ root, ref, files, git = gateGit, env = process.env } = {}) {
  const texts = new Map();
  for (const file of files) {
    const found = git(['grep', '-l', '-z', '--fixed-strings', file, ref], root, { env });
    if (found.status !== 0) continue;
    const named = String(found.stdout ?? '').split('\0').filter(Boolean)
      .map((entry) => (entry.startsWith(`${ref}:`) ? entry.slice(ref.length + 1) : entry))
      .filter((name) => TEST_FILE.test(name) && !texts.has(name)).slice(0, MAX_PROOFS);
    for (const name of named) {
      const shown = git(['cat-file', 'blob', `${ref}:${name}`], root, { env });
      if (shown.status === 0) texts.set(name, { file: name, text: shown.stdout });
    }
  }
  return [...texts.values()];
}

// The repository this checkout pushes to, or null: the facade's own reading of a remote URL, checked by the facade's own
// repository check. `repo` is the owner and name the forge's reads take, `served` the whole name its CLI takes.
function servedRepo({ root, git, env }) {
  for (const remote of ['origin', 'upstream']) {
    const url = git(['remote', 'get-url', remote], root, { env });
    const identity = url.status === 0 ? remoteIdentity(String(url.stdout ?? '').trim()) : null;
    const served = identity ? servedRepository(identity) : null;
    if (served) return { repo: identity.path, served, host: identity.host };
  }
  return null;
}

// What the forge says, for corroboration alone: { observed, ruleset }. `observed` is every check name the last
// DEAD_NAME_HEADS merged heads reported, null when they could not be read; `ruleset` is the contexts the forge itself
// requires, or why it has none. A read that fails costs a note and never a refusal.
export function readCorroboration(forge, where) {
  const local = localDefaultBranch(where);
  const served = servedRepo(where);
  if (!served) return { observed: null, defaultBranch: local, ruleset: { unavailable: 'this checkout names no repository on a forge' } };
  const { repo, served: whole, host } = served;
  let ruleset = null;
  let observed = null;
  let branch = null;
  try {
    branch = forge.repository(repo, { host })?.default_branch ?? null;
    ruleset = branch ? forge.requiredContexts(repo, branch, { host }) : { unavailable: 'the forge named no default branch' };
  } catch (error) {
    ruleset = { unavailable: String(error?.message ?? error).split('\n')[0] };
  }
  try {
    const merged = forge.mergedChanges(DEAD_NAME_HEADS, { fields: 'number,headRefOid', repo: whole });
    const heads = (Array.isArray(merged) ? merged : []).map((change) => change?.headRefOid).filter((sha) => typeof sha === 'string');
    observed = heads.flatMap((sha) => forge.checkRuns(repo, sha).map((run) => String(run?.name ?? ''))).filter(Boolean);
  } catch {
    observed = null;
  }
  return { observed, ruleset, defaultBranch: branch ?? local };
}

// The default branch this checkout's remote points at, from git alone, or null: the forge read is the first source, and
// this is what answers when gh cannot be reached.
function localDefaultBranch({ root, git, env }) {
  const read = git(['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], root, { env });
  const name = read.status === 0 ? String(read.stdout ?? '').trim() : '';
  return name.startsWith('origin/') ? name.slice('origin/'.length) : null;
}

// The expectation over the checkout at `root`, from git alone: the merge gate's read, which makes no forge call, since a
// poll must cost nothing, and asks for no corroboration, since a note refuses nothing. It reads the checkout's own
// workflow files at `ref`, which a pull request may change; the gate refuses a change under the workflow folder for an
// unattended merge in its own right, and that refusal is what keeps a branch from writing its own aggregator here.
export function localExpectation({ root, requiredChecks = [], conditionalChecks = [], defaultBranch = null, ref = 'HEAD', git = gateGit, env = process.env } = {}) {
  const { jobs, readProblem, absent = null } = readWorkflowJobs({ root, ref, git, env });
  const files = [...new Set(jobs.map((job) => job.file))];
  const tests = readProofTexts({ root, ref, files, git, env });
  return expectationReport({ jobs, requiredChecks, conditionalChecks, tests, readProblem, absent, defaultBranch });
}

// `[--ref REF] [--json]`, the ref defaulting to HEAD.
export function parseExpectationArgs(argv) {
  let ref = 'HEAD';
  const rest = [];
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--ref' || argv[i].startsWith('--ref=')) ref = argv[i].startsWith('--ref=') ? argv[i].slice('--ref='.length) : argv[++i] ?? '';
    else rest.push(argv[i]);
  }
  const unknown = rest.find((arg) => arg !== '--json');
  return { ref, asJson: rest.includes('--json'), usage: ref ? null : '--ref needs a commit or a branch' };
}

// The CLI body. `config` is the project's checked config; the rest are the test seams.
export function runExpectation(argv, config, { forge = forgeFor(undefined), git = gateGit, root = process.cwd(), env = process.env } = {}) {
  const { ref, asJson, usage } = parseExpectationArgs(argv);
  const unknown = argv.find((arg) => arg.startsWith('-') && arg !== '--json' && arg !== '--ref' && !arg.startsWith('--ref='));
  if (usage || unknown) {
    console.error(`error: ${usage ?? `unknown argument: ${unknown}`}`);
    return 3;
  }
  const where = { root, git, env };
  const { jobs, readProblem, absent = null } = readWorkflowJobs({ ...where, ref });
  const files = [...new Set(jobs.map((job) => job.file))];
  const tests = readProofTexts({ ...where, ref, files });
  const { observed, ruleset, defaultBranch } = readCorroboration(forge, where);
  const { requiredChecks = [], conditionalChecks = [] } = config?.github ?? {};
  const report = expectationReport({ jobs, requiredChecks, conditionalChecks, tests, observed, ruleset, readProblem, defaultBranch, absent });
  console.log(asJson ? JSON.stringify(report) : formatExpectation(report).join('\n'));
  return report.ok ? 0 : 1;
}
