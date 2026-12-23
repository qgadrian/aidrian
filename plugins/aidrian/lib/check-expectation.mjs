// `aidrian pr expectation [--ref REF] [--json]`: whether `github.requiredChecks` is sound, rather than merely non-empty.
// The merge gate's check 2 refuses a pull request whose working copy lists differ from the default branch's, and refuses
// a default branch that names no required check at all, but nothing says the names it does commit cover the checks that
// run. A list of four names on a repository where thirteen contexts run passes everything the four do not name.
//
// A context is **classified** when it is named in `github.requiredChecks`, named in `github.conditionalChecks`, or
// reached by an always-run aggregator job that is itself named in `github.requiredChecks` and is proven skip-proof. An
// aggregator is proven only when all of this holds (aggregatorProblem), since each part is a way for it to pass while a
// job it covers did not run:
//   - a `github.requiredChecks` entry names one of its own checks, so the merge waits for it;
//   - its `if:` names `always()`, so a failed or cancelled job it needs fails it instead of skipping it;
//   - it `needs:` the jobs in question;
//   - its own text names every artifact record those jobs upload, one per matrix combination, so a job cancelled before
//     a runner took it cannot read as passed through its result alone; and
//   - a test of this project holds that record list to the job matrices, so a shard added to a matrix with no record
//     named fails that test rather than passing silently.
// Without the test the aggregator is reported as unproven and grants no coverage: the jobs it needs are unclassified.
//
// It refuses (exit 1) on an unclassified context, an empty `requiredChecks`, a workflow file it cannot read or cannot
// parse, and a job whose matrix it cannot expand, since each of those is a check it cannot prove anyone waits for. It
// reports, and never refuses, on a required name no recent head reported (a dead name, over DEAD_NAME_HEADS heads) and
// on a forge ruleset weaker than this expectation: a private repository on a free plan has no rules at all, and that is
// a supported configuration, so the server's answer is corroboration and never authority. Exit 3 is a usage error.
//
// Every read is deterministic and token-free: git for the workflow and test files at a ref, and `gh` reads for the
// recent heads and the ruleset. No model call anywhere.

import { forgeCiFolder, forgeCiJobNames, forgeCiJobReports } from './forges/index.mjs';

// How many recent merged heads a required name must have reported on to count as live.
export const DEAD_NAME_HEADS = 5;

// Whether the job `job` reports a check on a pull request's head: its workflow runs on a change event other than a push,
// or its push trigger is not restricted to the default branch alone. A workflow whose push names branches this reading
// could not compare, including one whose default branch is unknown, counts as reporting, so an unreadable filter refuses
// rather than quietly excusing a job.
export function reportsOnChange(job, defaultBranch = null) {
  if (!job.onChange) return false;
  if ((job.changeEvents ?? []).some((event) => event !== 'push')) return true;
  if (job.pushBranches === null || !job.pushBranches.length || defaultBranch === null) return true;
  return job.pushBranches.some((pattern) => pattern !== defaultBranch);
}

// Whether any entry of `lists` names a check of `job`, by the forge's naming of a job's checks.
const names = (lists, job) => lists.some((entry) => typeof entry === 'string' && entry !== '' && forgeCiJobReports(job, entry));

// How a job reads in a sentence: its check names, or its id, with the file it sits in.
const label = (job) => `${JSON.stringify((forgeCiJobNames(job) ?? [job.id]).join(', '))} in ${job.file}`;

// The key of `job`'s env entries whose value names every record of `records`, or null: the list the aggregator holds
// itself to.
function recordKey(job, records) {
  const entries = Object.entries(job.env ?? {});
  return entries.find(([, tokens]) => records.every((record) => tokens.includes(record)))?.[0] ?? null;
}

// Whether a test of `tests` holds the record list `key` of the workflow `file` to the job matrices: it reads that file,
// names that list, and reads a matrix. A project that copies a required-check list without such a test gets no
// aggregator credit, which is the gap this check exists to find.
const heldByTest = (tests, file, key) => (tests ?? []).some(({ text }) => text.includes(file) && text.includes(key) && /matrix/u.test(text));

// Why the aggregator job `agg` is not proven skip-proof, or null when it is. `jobs` is every job read, each with its
// `file`.
export function aggregatorProblem(agg, jobs, { requiredChecks = [], tests = [] } = {}) {
  if (!names(requiredChecks, agg)) return `github.requiredChecks names no check of ${label(agg)}, so no merge waits for it`;
  if (!agg.always) return `${label(agg)} has no \`if: always()\`, so a failed or cancelled job it needs skips it instead of failing it`;
  const needed = jobs.filter((job) => job.file === agg.file && (agg.needs ?? []).includes(job.id));
  if (!needed.length) return `${label(agg)} needs no job of its own file`;
  if (needed.some((job) => job.uploads === null)) return `${label(agg)} needs a job whose record name this check cannot read`;
  const records = needed.flatMap((job) => job.uploads);
  if (!records.length) return `the jobs ${label(agg)} needs upload no record of having passed, so its result alone would have to prove they ran`;
  const key = recordKey(agg, records);
  if (!key) return `${label(agg)} does not name every record of the jobs it needs (${records.join(', ')}), so a job cancelled before a runner took it would read as passed`;
  if (!heldByTest(tests, agg.file, key)) {
    return `no test of this project holds ${label(agg)}'s ${key} list to the job matrices: add a test that reads ${agg.file} and asserts ${key} over every matrix combination of the jobs it needs`;
  }
  return null;
}

// How each job that reports a check on a pull request is classified: { rows, unproven }. A row is { job, how }, `how`
// null for a job nothing classifies. `unproven` is each aggregator that would have covered a job and why it does not.
export function classifyChecks({ jobs = [], requiredChecks = [], conditionalChecks = [], tests = [], defaultBranch = null } = {}) {
  const runs = jobs.filter((job) => reportsOnChange(job, defaultBranch));
  const judged = new Map();
  const credit = (agg) => {
    if (!judged.has(agg)) judged.set(agg, aggregatorProblem(agg, runs, { requiredChecks, tests }));
    return judged.get(agg);
  };
  const covering = (job) => runs.filter((each) => each !== job && each.file === job.file && (each.needs ?? []).includes(job.id));
  const rows = runs.map((job) => {
    if (names(requiredChecks, job)) return { job, how: 'github.requiredChecks' };
    if (names(conditionalChecks, job)) return { job, how: 'github.conditionalChecks' };
    const proven = covering(job).find((agg) => credit(agg) === null);
    return { job, how: proven ? `the aggregator ${label(proven)}` : null };
  });
  const unproven = [...judged].filter(([, problem]) => problem !== null).map(([, problem]) => problem);
  return { rows, unproven: [...new Set(unproven)] };
}

// Why a job's own shape leaves it unreadable, or null: a matrix this scan could not expand, or a name holding an
// expression no matrix value answers. Either one hides how many checks the job reports, so it refuses.
const unreadable = (job) => {
  if (job.matrixValues === null) return `the \`strategy.matrix\` of ${JSON.stringify(job.name ?? job.id)} in ${job.file} cannot be read, so how many checks it reports is unknown`;
  if (forgeCiJobNames(job) === null) return `the check names of ${JSON.stringify(job.name ?? job.id)} in ${job.file} hold an expression this check cannot fill in`;
  return null;
};

// What the forge's own required contexts say about `expected`, as a note, or null: each context this project expects and
// the forge does not require, and nothing when the forge requires them all. A forge with no rules at all, or one whose
// rules this user may not read, answers { unavailable }, which is one note and never a refusal.
function rulesetNote(ruleset, expected) {
  if (!ruleset) return null;
  if (ruleset.unavailable) return `the forge requires no check of its own here (${ruleset.unavailable}): this expectation is the only floor, which is a supported configuration`;
  const required = new Set(ruleset.contexts ?? []);
  if (!required.size) return 'the forge requires no check of its own here: no active rule names one, which a private repository on a free plan never can; this expectation is the only floor, and that is a supported configuration';
  const missing = expected.filter((context) => !required.has(context));
  if (!missing.length) return `the forge requires every one of the ${expected.length} contexts this project expects`;
  return `the forge is weaker than this expectation: it requires ${required.size} context${required.size === 1 ? '' : 's'} and does not require ${missing.join(', ')}; corroboration only, so nothing here is refused for it`;
}

// Each `requiredChecks` entry that no job reports and that no head of `observed` reported: a name that matches nothing
// holds nothing to account. Null `observed` means the heads were not read, and then only the jobs are asked.
function deadNames({ requiredChecks, jobs, observed }) {
  return requiredChecks.filter((entry) => !jobs.some((job) => forgeCiJobReports(job, entry))
    && !(observed ?? []).some((name) => name.includes(entry)))
    .map((entry) => (observed === null
      ? `github.requiredChecks names ${JSON.stringify(entry)}, which no job of the workflow files reports; the last ${DEAD_NAME_HEADS} heads were not read, so whether another producer reports it is unknown`
      : `github.requiredChecks names ${JSON.stringify(entry)}, which no job reports and no check reported on the last ${DEAD_NAME_HEADS} merged heads: a dead name holds nothing to account`));
}

// The whole answer: { ok, problems, notes, rows }. `problems` refuses, `notes` never does.
export function expectationReport({
  jobs = [], requiredChecks = [], conditionalChecks = [], tests = [], observed = null, ruleset = null, readProblem = null,
  defaultBranch = null, absent = null,
} = {}) {
  const problems = [];
  const notes = [];
  if (readProblem) problems.push(readProblem);
  if (absent) notes.push(absent);
  if (!requiredChecks.length) problems.push('github.requiredChecks names no check, so a check that has not registered would read as passed');
  const runs = jobs.filter((job) => reportsOnChange(job, defaultBranch));
  problems.push(...runs.map(unreadable).filter(Boolean));
  const { rows, unproven } = classifyChecks({ jobs, requiredChecks, conditionalChecks, tests, defaultBranch });
  if (defaultBranch === null && jobs.some((job) => job.onChange && !(job.changeEvents ?? []).some((event) => event !== 'push'))) {
    notes.push('the default branch could not be read, so a workflow that runs only on a push to it counts as reporting on a pull request head');
  }
  for (const { job, how } of rows) {
    if (how === null) problems.push(`nothing classifies ${label(job)}: name it in github.requiredChecks or github.conditionalChecks, or cover it with a proven aggregator`);
  }
  notes.push(...unproven.map((why) => `an aggregator grants no coverage: ${why}`));
  notes.push(...deadNames({ requiredChecks, jobs: runs, observed }));
  const expected = [...new Set(rows.flatMap(({ job }) => forgeCiJobNames(job) ?? []))];
  const note = rulesetNote(ruleset, expected);
  if (note) notes.push(note);
  return { ok: problems.length === 0, problems, notes, rows: rows.map(({ job, how }) => ({ checks: forgeCiJobNames(job) ?? [job.id], file: job.file, classifiedBy: how })) };
}

// The lines the command prints for `report`.
export function formatExpectation(report) {
  const plural = (count) => (count === 1 ? '' : 's');
  const counted = `${report.rows.length} job${plural(report.rows.length)} report checks on a pull request`;
  const verdict = report.ok ? `sound: ${counted}, each classified` : `unsound: ${report.problems.length} problem${plural(report.problems.length)} (${counted})`;
  return [
    verdict,
    ...report.problems.map((problem) => `  problem: ${problem}`),
    ...report.notes.map((note) => `  note: ${note}`),
  ];
}

// The gate reads the expectation at most once for a verdict, however many of its checks ask for it: a poll must cost no
// forge read it already made (lib/pr-auto-merge.mjs). `read` is called on the first ask alone, and its answer is kept.
export function onceExpectation(read) {
  let answer;
  return () => {
    if (answer === undefined) answer = read();
    return answer;
  };
}

// The folder whose files hold the jobs: the forge's, never a GitHub path written here.
export const workflowFolder = () => forgeCiFolder();
