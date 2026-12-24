// `aidrian pr expectation` (lib/check-expectation.mjs, check-expectation-read.mjs): whether github.requiredChecks covers
// every check that runs, rather than merely naming one. The gap it exists to close is a project that copies a short
// required-check list without the always-run aggregator that makes it sound: the list then passes everything it does not
// name. This repository's four-entry list is sound only because `Check (Node N)` is `if: always()`, needs every other
// job, names one artifact record per matrix combination, and test/ci-workflow.test.mjs holds that record list to the job
// matrices. Each of those four is asserted on its own, so the credit cannot be granted without any one of them.
//
// The forge's own ruleset is corroboration: a weaker ruleset is a note, and a repository with no rules at all — a
// private repository on a free plan — refuses nothing, since that is a supported configuration.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { aggregatorProblem, classifyChecks, expectationReport, onceExpectation, reportsOnChange } from '../plugins/aidrian/lib/check-expectation.mjs';
import { localExpectation, readWorkflowJobs, runExpectation } from '../plugins/aidrian/lib/check-expectation-read.mjs';
import { workflowJobs } from '../plugins/aidrian/lib/forges/github-runners.mjs';
import { jobCheckNames } from '../plugins/aidrian/lib/forges/github-workflow.mjs';
import { checksProblem } from '../plugins/aidrian/lib/pr-auto-merge.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const CI = readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8');
// The workflow that reports the fourth required name, so the thirteen contexts are all of them.
const TITLE = readFileSync(path.join(ROOT, '.github/workflows/pr-title.yml'), 'utf8');
// This repository's own list: three aggregator names and the title check, and not one of the nine jobs that run the suite.
const REQUIRED = JSON.parse(readFileSync(path.join(ROOT, '.aidrian/config.json'), 'utf8')).github.requiredChecks;
// The test that holds the aggregator's record list to the job matrices, as the project ships it.
const HELD = [{ file: 'test/ci-workflow.test.mjs', text: readFileSync(path.join(ROOT, 'test/ci-workflow.test.mjs'), 'utf8') }];

const jobsOf = (text, file = '.github/workflows/ci.yml') => workflowJobs(text).map((job) => ({ ...job, file }));
// Every job of this repository's two workflows that report on a pull request head, with `text` standing in for ci.yml.
const bothOf = (text) => [...jobsOf(text), ...jobsOf(TITLE, '.github/workflows/pr-title.yml')];
const report = (text, options = {}) => expectationReport({ jobs: bothOf(text), requiredChecks: REQUIRED, tests: HELD, defaultBranch: 'main', ...options });
const problemsOf = (text, options) => report(text, options).problems.join('\n');

// The same workflow with its aggregator job taken out: the four-entry list then names nothing that waits for the nine.
const withoutAggregator = CI.slice(0, CI.indexOf('  check:\n'));
// The same workflow whose aggregator is not always-run: a cancelled shard skips it instead of failing it.
const withoutAlways = CI.replace('    if: always()\n', '');
// The same workflow whose aggregator names one record fewer than the matrices produce.
const shortRecords = CI.replace('passed-tests-node26-shard2 ', '');

test('this repository is sound: the four-entry list classifies all thirteen contexts through its proven aggregator', () => {
  const answer = report(CI);
  assert.deepEqual(answer.problems, []);
  assert.equal(answer.ok, true);
  const classified = answer.rows.flatMap((row) => row.checks);
  assert.equal(classified.length, 13, classified.join(', '));
  assert.ok(classified.includes('Tests (Node 26, 2/2)'), 'the shards are classified, by the aggregator rather than by name');
  assert.ok(classified.includes('Static checks (Node 22)'));
  const shards = answer.rows.find((row) => row.checks.includes('Tests (Node 22, 1/2)'));
  assert.match(shards.classifiedBy, /^the aggregator "Check \(Node 22\), Check \(Node 24\), Check \(Node 26\)"/u);
  assert.equal(answer.rows.find((row) => row.checks.includes('Check (Node 22)')).classifiedBy, 'github.requiredChecks');
});

test('the same four-entry list with no aggregator refuses, naming every uncovered job with its expanded matrix values', () => {
  const answer = report(withoutAggregator);
  assert.equal(answer.ok, false);
  const said = answer.problems.join('\n');
  for (const name of ['Tests (Node 22, 1/2)', 'Tests (Node 24, 2/2)', 'Tests (Node 26, 1/2)', 'Static checks (Node 24)']) {
    assert.ok(said.includes(name), `${name} is named: ${said}`);
  }
  assert.equal(answer.problems.length, 2, 'one problem a job, over its own matrix');
  assert.match(said, /name it in github\.requiredChecks or github\.conditionalChecks, or cover it with a proven aggregator/u);
});

test('an aggregator grants coverage only when it is itself required, always-run, needs the jobs, names every record, and a test holds that list to the matrices', () => {
  // Each clause fails on its own, so dropping any one of the five takes the credit away and the nine jobs go unclassified.
  const cases = [
    ['not required', CI, { requiredChecks: ['Conventional Commit title'] }, /names no check of .*Check \(Node 22\)/u],
    ['not always-run', withoutAlways, {}, /has no `if: always\(\)`/u],
    ['a record short', shortRecords, {}, /does not name every record of the jobs it needs/u],
    ['no test holds the list', CI, { tests: [] }, /no test of this project holds .* RECORDS list to the job matrices/u],
    ['a test that reads another workflow', CI, { tests: [{ file: 'test/other.test.mjs', text: 'RECORDS over the matrix of .github/workflows/release.yml' }] }, /no test of this project holds/u],
  ];
  for (const [why, text, options, expected] of cases) {
    const answer = report(text, options);
    assert.equal(answer.ok, false, `${why}: it must not pass`);
    assert.match(answer.notes.join('\n'), expected, why);
    assert.ok(answer.problems.some((problem) => problem.includes('Tests (Node 22, 1/2)')), `${why}: the jobs it would have covered are unclassified`);
  }
  // And with all five, the aggregator itself has no problem.
  const [aggregator] = jobsOf(CI).filter((job) => job.id === 'check');
  assert.equal(aggregatorProblem(aggregator, jobsOf(CI), { requiredChecks: REQUIRED, tests: HELD }), null);
});

test('a test that names the workflow but asserts no matrix, or names the file alone, holds nothing', () => {
  const texts = [
    'reads .github/workflows/ci.yml and asserts RECORDS',
    'reads .github/workflows/ci.yml over every matrix combination',
    'RECORDS over every matrix combination',
  ];
  for (const text of texts) {
    const answer = report(CI, { tests: [{ file: 'test/guess.test.mjs', text }] });
    assert.equal(answer.ok, false, text);
  }
  assert.equal(report(CI, { tests: [{ file: 'test/held.test.mjs', text: 'reads .github/workflows/ci.yml, asserts RECORDS over the matrix' }] }).ok, true);
});

test('the shards are named in the list instead: the literal list is sound with no aggregator at all', () => {
  const literal = [...REQUIRED, 'Tests (Node', 'Static checks (Node'];
  assert.deepEqual(report(withoutAggregator, { requiredChecks: literal }).problems, []);
});

test('a matrix this reading cannot expand refuses, rather than crediting a job it could not read', () => {
  const included = CI.replace('        node: [22, 24, 26]\n        shard: [1, 2]\n', '        node: [22, 24, 26]\n        include:\n          - shard: 1\n');
  assert.match(problemsOf(included), /`strategy\.matrix` of "Tests \(Node \$\{\{ matrix\.node \}\}, \$\{\{ matrix\.shard \}\}\/2\)".*cannot be read/u);
  const expression = CI.replace('        node: [22, 24, 26]', '        node: ${{ fromJSON(inputs.nodes) }}');
  assert.match(problemsOf(expression), /cannot be read/u);
  // A name holding an expression no matrix value answers hides how the check is named.
  const other = CI.replace('    name: Static checks (Node ${{ matrix.node }})', '    name: Static checks (${{ github.run_id }})');
  assert.match(problemsOf(other), /hold an expression this check cannot fill in/u);
});

test('an empty github.requiredChecks refuses, and so does a workflow file that cannot be read or parsed', () => {
  assert.match(problemsOf(CI, { requiredChecks: [] }), /github\.requiredChecks names no check/u);
  assert.match(expectationReport({ readProblem: 'could not read .github/workflows at HEAD with git', requiredChecks: REQUIRED }).problems.join('\n'), /could not read/u);
  // git answering nothing for the folder's files: the reader refuses rather than reading an empty set as no checks.
  const failing = (args) => (args[0] === 'rev-parse' ? { status: 0, stdout: 'sha\n' } : { status: args[0] === 'ls-tree' ? 0 : 1, stdout: args[0] === 'ls-tree' ? 'ci.yml\0' : '' });
  assert.match(readWorkflowJobs({ root: ROOT, ref: 'HEAD', git: failing }).readProblem, /could not read \.github\/workflows\/ci\.yml at HEAD/u);
  // A text whose jobs it cannot find, while the file declares them, is a parse failure, never an absence of checks.
  const unparsed = (args) => ({ status: 0, stdout: args[0] === 'ls-tree' ? 'ci.yml\0' : args[0] === 'rev-parse' ? 'sha\n' : 'on: [pull_request]\njobs:\n\t test:\n' });
  assert.match(readWorkflowJobs({ root: ROOT, ref: 'HEAD', git: unparsed }).readProblem, /declares jobs this check cannot read/u);
  // A ref git does not have refuses before any listing.
  const noRef = () => ({ status: 1, stdout: '' });
  assert.match(readWorkflowJobs({ root: ROOT, ref: 'deadbeef', git: noRef }).readProblem, /git has no commit deadbeef/u);
});

test('a workflow that runs only on a push to the default branch reports on no pull request head', () => {
  const release = readFileSync(path.join(ROOT, '.github/workflows/release.yml'), 'utf8');
  const [job] = workflowJobs(release);
  assert.deepEqual(job.pushBranches, ['main']);
  assert.equal(reportsOnChange(job, 'main'), false);
  // With the default branch unknown, or with the push naming another branch too, it counts as reporting: it fails closed.
  assert.equal(reportsOnChange(job, null), true);
  assert.equal(reportsOnChange({ ...job, pushBranches: ['main', 'release/*'] }, 'main'), true);
  assert.equal(reportsOnChange({ ...job, pushBranches: null }, 'main'), true);
  assert.equal(reportsOnChange({ ...job, onChange: false }, 'main'), false);
  const answer = expectationReport({ jobs: jobsOf(release, '.github/workflows/release.yml'), requiredChecks: REQUIRED, tests: HELD, defaultBranch: null });
  assert.match(answer.notes.join('\n'), /the default branch could not be read/u);
});

test('a required name no job reports and no recent head reported is a dead name, and a note, never a refusal', () => {
  const withDead = report(CI, { requiredChecks: [...REQUIRED, 'Nightly soak'], observed: ['Check (Node 22)'] });
  assert.equal(withDead.ok, true, 'a dead name refuses nothing');
  assert.match(withDead.notes.join('\n'), /names "Nightly soak", which no job reports and no check reported on the last 5 merged heads/u);
  const live = report(CI, { requiredChecks: [...REQUIRED, 'Nightly soak'], observed: ['Nightly soak (deps)'] });
  assert.ok(!live.notes.some((note) => note.includes('Nightly soak')), live.notes.join('\n'));
  const unread = report(CI, { requiredChecks: [...REQUIRED, 'Nightly soak'], observed: null });
  assert.match(unread.notes.join('\n'), /the last 5 heads were not read/u);
});

test('a ruleset weaker than this expectation is a note naming each context the forge does not require, and never refuses', () => {
  // The ruleset this repository's owner configured: the three aggregators, and not the six shards, three static checks, or the title.
  const answer = report(CI, { ruleset: { contexts: ['Check (Node 22)', 'Check (Node 24)', 'Check (Node 26)'] } });
  assert.deepEqual(answer.problems, []);
  const note = answer.notes.find((each) => each.includes('weaker'));
  assert.match(note, /it requires 3 contexts and does not require Tests \(Node 22, 1\/2\)/u);
  for (const name of ['Static checks (Node 26)', 'Conventional Commit title', 'Tests (Node 26, 2/2)']) assert.ok(note.includes(name), name);
  assert.ok(!note.includes('does not require Check (Node 22)'), 'what it does require is not listed as missing');
  // No rule at all, a plan that offers none, and a read that failed are each one note and no refusal.
  for (const ruleset of [{ contexts: [] }, { unavailable: 'the plan offers no rulesets' }, null]) {
    const read = report(CI, { ruleset });
    assert.deepEqual(read.problems, [], JSON.stringify(ruleset));
    assert.equal(read.notes.filter((each) => each.includes('forge')).length, ruleset === null ? 0 : 1, JSON.stringify(ruleset));
  }
  // A forge that requires every context says so.
  const every = report(CI, { ruleset: { contexts: report(CI).rows.flatMap((row) => row.checks) } });
  assert.match(every.notes.join('\n'), /requires every one of the 13 contexts/u);
});

test('the command reads this repository at HEAD and exits 0, through git alone and no model call', (t) => {
  const lines = [];
  t.mock.method(console, 'log', (line) => lines.push(line));
  const calls = [];
  const forge = {
    repository: () => ({ default_branch: 'main' }),
    requiredContexts: (...args) => {
      calls.push(args);
      return { contexts: ['Check (Node 22)', 'Check (Node 24)', 'Check (Node 26)'] };
    },
    mergedChanges: () => [],
    checkRuns: () => [],
  };
  const config = { github: { requiredChecks: REQUIRED, conditionalChecks: [] } };
  assert.equal(runExpectation(['--json'], config, { forge, root: ROOT }), 0);
  const answer = JSON.parse(lines.at(-1));
  assert.equal(answer.ok, true);
  assert.equal(answer.rows.flatMap((row) => row.checks).length, 13);
  assert.match(answer.notes.join('\n'), /weaker than this expectation/u);
  // The repository comes from this checkout's own remote, so the test names no owner: its shape and its branch are what matter.
  assert.equal(calls.length, 1, 'the ruleset is read once');
  assert.match(calls[0][0], /^[\w.-]+\/[\w.-]+$/u, 'the owner and name the forge reads take, with no host');
  assert.equal(calls[0][1], 'main', 'for the default branch');
  // An unknown argument is a usage error, not an unsound verdict.
  t.mock.method(console, 'error', () => {});
  assert.equal(runExpectation(['--wat'], config, { forge, root: ROOT }), 3);
});

test('the gate reads the expectation at most once for a verdict, and an unsound list is a checks refusal', () => {
  let reads = 0;
  const unsound = onceExpectation(() => {
    reads += 1;
    return { problems: ['nothing classifies "Tests (Node 22, 1/2)" in .github/workflows/ci.yml'], notes: [] };
  });
  const lists = { requiredChecks: ['Check (Node 22)'], conditionalChecks: [], ignoreCancelledChecks: [] };
  const policy = { github: lists, state: { dir: '.aidrian' } };
  const working = { errors: [], current: true, config: { github: lists, state: { dir: '.aidrian' } } };
  const problem = checksProblem(policy, working, 'owner/repo main', unsound);
  assert.match(problem, /github\.requiredChecks is not proven complete: nothing classifies "Tests \(Node 22, 1\/2\)"/u);
  checksProblem(policy, working, 'owner/repo main', unsound);
  assert.equal(reads, 1, 'however many checks ask, the read happens once');
  // A sound list adds no refusal, and the gate without the reader keeps its answer.
  const sound = onceExpectation(() => ({ problems: [], notes: [] }));
  assert.equal(checksProblem(policy, working, 'owner/repo main', sound), null);
  assert.equal(checksProblem(policy, working, 'owner/repo main'), null);
});

test('the gate\'s own read of this checkout is sound, and makes no forge call', () => {
  const answer = localExpectation({ root: ROOT, requiredChecks: REQUIRED, conditionalChecks: [], defaultBranch: 'main' });
  assert.deepEqual(answer.problems, []);
  assert.deepEqual(answer.notes, [], 'the gate asks for no corroboration: a note refuses nothing');
});

test('classifyChecks names the aggregator that covered each job, so a credit is visible rather than implied', () => {
  const { rows, unproven } = classifyChecks({ jobs: jobsOf(CI), requiredChecks: REQUIRED, tests: HELD });
  assert.deepEqual(unproven, []);
  assert.deepEqual(rows.map((row) => row.job.id), ['test', 'static', 'check']);
  assert.equal(rows.filter((row) => row.how === null).length, 0);
  const { unproven: why } = classifyChecks({ jobs: jobsOf(CI), requiredChecks: REQUIRED, tests: [] });
  assert.equal(why.length, 1);
  assert.match(why[0], /no test of this project holds/u);
});

test('the scan reads the graph of this repository\'s own ci.yml: needs, always, the matrices, the records, and the env', () => {
  const [tests, statics, check] = workflowJobs(CI);
  assert.deepEqual(check.needs, ['test', 'static']);
  assert.equal(check.always, true);
  assert.equal(tests.always, false);
  assert.equal(tests.matrixValues.length, 6);
  assert.deepEqual(tests.matrixValues[0], { node: '22', shard: '1' });
  assert.deepEqual(statics.uploads, ['passed-static-node22', 'passed-static-node24', 'passed-static-node26']);
  assert.equal(tests.uploads.length, 6);
  assert.ok(tests.uploads.includes('passed-tests-node26-shard2'));
  assert.deepEqual(check.env.RECORDS, [...tests.uploads, ...statics.uploads]);
  assert.deepEqual(jobCheckNames(statics), ['Static checks (Node 22)', 'Static checks (Node 24)', 'Static checks (Node 26)']);
  // The fields the runner check reads are unchanged by any of this.
  assert.equal(tests.matrix, true);
  assert.deepEqual(tests.labels, ['ubuntu-latest']);
  assert.equal(tests.selfHosted, false);
  assert.equal(tests.onChange, true);
});
