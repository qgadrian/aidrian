// The runner check of a project run (lib/project-runners.mjs): the preflight blocks, and a start halts, when no runner
// can serve the labels a required CI job of a workflow that runs for a change asks for, since that job's checks would
// stay queued for good: no runner of a personal account's repository with them online, or, for an organization's, a job
// that asks for them queued for long too. A start reads the runners again before it halts. A runner GitHub hosts is never
// asked after, and a forge that cannot list the runners gives a note, never a block. The fixture is
// test/project-start-fixture.mjs.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createGithubForge } from '../plugins/aidrian/lib/forges/github.mjs';
import { runnerRows, workflowJobs } from '../plugins/aidrian/lib/forges/github-runners.mjs';
import { REREAD_MS, requiredJob, runnerCheck } from '../plugins/aidrian/lib/project-runners.mjs';
import { runFixture } from './project-start-fixture.mjs';

// A workflow whose required job asks for a self-hosted runner with the label `light`, beside one GitHub hosts.
const SELF_HOSTED = `name: CI
on: [pull_request]
jobs:
  check:
    name: Check
    runs-on: [self-hosted, light]
    steps:
      - run: npm test
  lint:
    runs-on: ubuntu-latest
    steps:
      - run: npm run lint
`;
// The same jobs, all on runners GitHub hosts.
const HOSTED = `on: pull_request
jobs:
  check:
    name: Check
    runs-on: ubuntu-latest
  build:
    name: Check build
    runs-on: [ubuntu-24.04]
`;
const runner = (name, status, labels = ['self-hosted', 'Linux', 'X64', 'light']) => ({ name, online: status === 'online', labels });
const REPOSITORY = { host: 'github.com', owner: 'acme', name: 'widgets' };

test('workflowJobs reads each job\'s runs-on in the shapes GitHub documents, and no label from an expression', () => {
  const text = `# a comment
on: push
jobs:
  inline:
    runs-on: self-hosted   # one label
  flow:
    name: "Check (Node \${{ matrix.node }})"
    runs-on: [ self-hosted, 'light' ]
  block:
    runs-on:
      - self-hosted
      - heavy
  sibling:
    runs-on:
    - self-hosted
    - gpu
    steps:
      - run: echo
  grouped:
    runs-on:
      group: builders
      labels: [self-hosted, arm64]
  groupedBlock:
    runs-on:
      group: builders
      labels:
        - self-hosted
        - big
  flowMap:
    runs-on: { group: builders, labels: self-hosted }
  groupOnly:
    runs-on:
      group: builders
  matrix:
    runs-on: \${{ matrix.os }}
  reusable:
    uses: ./.github/workflows/other.yml
  hosted:
    runs-on: macos-latest
    steps:
      - run: |
          runs-on: [self-hosted, fake]
`;
  const jobs = Object.fromEntries(workflowJobs(text).map((job) => [job.id, job]));
  assert.deepEqual(Object.keys(jobs), ['inline', 'flow', 'block', 'sibling', 'grouped', 'groupedBlock', 'flowMap', 'groupOnly', 'matrix', 'reusable', 'hosted']);
  assert.deepEqual(jobs.inline.labels, ['self-hosted']);
  assert.deepEqual([jobs.flow.name, jobs.flow.labels], ['Check (Node ${{ matrix.node }})', ['self-hosted', 'light']]);
  assert.deepEqual(jobs.block.labels, ['self-hosted', 'heavy']);
  assert.deepEqual(jobs.sibling.labels, ['self-hosted', 'gpu'], 'a block list at its key\'s own indent');
  assert.deepEqual(jobs.grouped.labels, ['self-hosted', 'arm64']);
  assert.deepEqual(jobs.groupedBlock.labels, ['self-hosted', 'big']);
  assert.deepEqual(jobs.flowMap.labels, ['self-hosted']);
  for (const id of ['groupOnly', 'matrix', 'reusable']) assert.equal(jobs[id].labels, null, id);
  assert.deepEqual(jobs.hosted.labels, ['macos-latest'], 'a run script\'s text is no runs-on');
  assert.deepEqual(Object.values(jobs).filter((job) => job.selfHosted).map((job) => job.id), ['inline', 'flow', 'block', 'sibling', 'grouped', 'groupedBlock', 'flowMap']);
  assert.ok(Object.values(jobs).every((job) => job.onChange), 'a push workflow runs for a change');
  assert.deepEqual(workflowJobs('on: push\nname: no jobs\n'), []);
  assert.deepEqual(workflowJobs(HOSTED).map((job) => job.selfHosted), [false, false], 'GitHub-hosted labels ask no self-hosted runner');
});

test('a job counts as required when a required check\'s name may come from it, as pr-checks matches names', () => {
  assert.equal(requiredJob({ id: 'check', name: 'Check' }, ['Check']), true);
  assert.equal(requiredJob({ id: 'check', name: 'Check (Node ${{ matrix.node }})' }, ['Check (Node 22)']), true, 'a matrix name filled in');
  assert.equal(requiredJob({ id: 'check', name: 'Check (Node ${{ matrix.node }})' }, ['Check']), true, 'a part of the name');
  assert.equal(requiredJob({ id: 'test', name: null, matrix: true }, ['test (22)']), true, 'a nameless matrix job reports its id and its values');
  assert.equal(requiredJob({ id: 'test', name: null, matrix: false }, ['test (22)']), false, 'another job supplies the matrix check');
  assert.equal(requiredJob({ id: 'test', name: null, matrix: false }, ['test']), true);
  assert.equal(requiredJob({ id: 'lint', name: 'Lint' }, ['Check']), false);
  assert.equal(requiredJob({ id: 'check', name: 'Check' }, []), false);
  // A name of expressions alone says no text the check can know, so it matches no entry rather than every one.
  for (const name of ['${{ matrix.name }}', '${{ matrix.a }} ${{ matrix.b }}']) assert.equal(requiredJob({ id: 'deploy', name }, ['build', 'test (gpu)']), false, name);
  assert.equal(requiredJob({ id: 'deploy', name: '${{ matrix.os }} build' }, ['build']), true, 'its text between expressions still counts');
  // An entry that names a whole name (check-names.mjs) names the job of that name, and not the jobs whose names hold it
  // in part: the runner check reads the entries the verdict reads, so an aggregate gate keeps its runner guard.
  assert.equal(requiredJob({ id: 'e2e', name: '🎭 E2E' }, ['=🎭 E2E']), true, 'the gate itself');
  assert.equal(requiredJob({ id: 'shard', name: '🎭 E2E Shard ${{ matrix.shard }}/6' }, ['=🎭 E2E']), false, 'a shard whose name holds it in part');
  assert.equal(requiredJob({ id: 'report', name: '🎭 E2E Report' }, ['=🎭 E2E']), false, 'the report job beside it');
  assert.equal(requiredJob({ id: 'check', name: 'Check (Node ${{ matrix.node }})' }, ['=Check (Node 22)']), true, 'a matrix name a value fills in');
  assert.equal(requiredJob({ id: 'check', name: 'Check (Node ${{ matrix.node }})' }, ['=Check']), false, 'no value makes that whole name');
});

test('runnerRows reads GitHub\'s runner pages, and the adapter lists the repository\'s runners on the pinned host in one call', () => {
  const pages = [{ total_count: 2, runners: [{ id: 1, name: 'box-1', status: 'offline', labels: [{ name: 'self-hosted' }, { name: 'light' }] }] }, { runners: [{ id: 2, name: 'box-2', status: 'online', busy: true, labels: [{ name: 'self-hosted' }] }] }];
  assert.deepEqual(runnerRows(pages), [{ name: 'box-1', online: false, labels: ['self-hosted', 'light'] }, { name: 'box-2', online: true, labels: ['self-hosted'] }]);
  const calls = [];
  const forge = createGithubForge({ cwd: '/repo', run: (args) => (calls.push(args), JSON.stringify(pages)) });
  assert.deepEqual(forge.runners('acme/widgets', { host: 'github.com' }).map((each) => each.name), ['box-1', 'box-2']);
  assert.deepEqual(calls, [['api', '--hostname', 'github.com', 'repos/acme/widgets/actions/runners?per_page=100', '--paginate', '--slurp']]);
  assert.equal(forge.queuedJobs, undefined, 'no queued-job read');
});

test('workflowJobs reads a workflow\'s triggers: only one that runs for a change a pull request waits on counts', () => {
  const job = '\njobs:\n  check:\n    name: Check\n    runs-on: [self-hosted, light]\n';
  const onChange = (on) => workflowJobs(`name: CI\n${on}${job}`)[0].onChange;
  for (const on of ['on: pull_request', 'on: [push, pull_request]', '"on": merge_group', 'on: { pull_request_target: { types: [opened] } }', 'on: { "pull_request": { types: [opened] } }', 'on: pull_request_review', 'on: [deployment]', 'on: deployment_status', 'on:\n  pull_request:\n    branches: [main]\n  workflow_dispatch:', 'on:\n  - release\n  - push', 'on: [\n    release,\n    pull_request\n  ]']) {
    assert.equal(onChange(on), true, on);
  }
  for (const on of ['on: release', 'on: [release, workflow_dispatch]', 'on:\n  schedule:\n    - cron: "0 3 * * *"\n  workflow_dispatch:', 'on:\n  release:\n    types: [published]', 'on: workflow_call', '']) {
    assert.equal(onChange(on), false, on);
  }
});

test('workflowJobs reads a flow list over several lines, and an apostrophe inside a word opens no quote', () => {
  const jobs = Object.fromEntries(workflowJobs(`on: pull_request
jobs:
  spread:
    name: Don't ship # a comment
    runs-on: [
      self-hosted,
      gpu
    ]
  spreadLabels:
    runs-on:
      group: builders
      labels: [
        self-hosted, arm64 ]
  unclosed:
    runs-on: [self-hosted,
`).map((each) => [each.id, each]));
  assert.deepEqual([jobs.spread.name, jobs.spread.labels, jobs.spread.selfHosted], ['Don\'t ship', ['self-hosted', 'gpu'], true]);
  assert.deepEqual(jobs.spreadLabels.labels, ['self-hosted', 'arm64']);
  assert.equal(jobs.unclosed.labels, null, 'a collection no line closes names no label');
});

test('workflowJobs reads a quoted key as the same key unquoted, and says which job declares a matrix', () => {
  const jobs = Object.fromEntries(workflowJobs(`'on': pull_request
"jobs":
  "build":
    "name": Other
    'runs-on': { "group": builders, "labels": [self-hosted, light] }
  quotedLabels:
    "runs-on":
      "labels": [self-hosted, gpu]
    "strategy":
      fail-fast: false
      "matrix":
        node: [22, 24]
  flow:
    runs-on: self-hosted
    strategy: { fail-fast: false, matrix: { node: [22] } }
  flowBelow:
    runs-on: self-hosted
    strategy:
      { fail-fast: false,
        matrix: { node: [22] } }
  expression:
    runs-on: self-hosted
    strategy:
      matrix: \${{ fromJson(needs.plan.outputs.matrix) }}
  none:
    runs-on: self-hosted
    strategy:
      fail-fast: false
    env:
      matrix: no
`).map((each) => [each.id, each]));
  assert.deepEqual([jobs.build.name, jobs.build.labels, jobs.build.onChange], ['Other', ['self-hosted', 'light'], true]);
  assert.equal(requiredJob(jobs.build, ['build']), false, 'its check is named Other');
  assert.deepEqual(jobs.quotedLabels.labels, ['self-hosted', 'gpu']);
  assert.deepEqual(Object.values(jobs).map((job) => [job.id, job.matrix]), [['build', false], ['quotedLabels', true], ['flow', true], ['flowBelow', true], ['expression', true], ['none', false]]);
});

// A repository whose base tip holds `workflows` in the CI folder, and its tip.
function repository(t, workflows) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-runners-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, '.github', 'workflows'), { recursive: true });
  writeFileSync(path.join(root, 'README.md'), '# widgets\n');
  for (const [file, text] of Object.entries(workflows)) writeFileSync(path.join(root, '.github', 'workflows', file), text);
  const git = (...args) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('add', '.');
  git('commit', '-q', '-m', 'ci');
  return { root, tip: git('rev-parse', 'HEAD') };
}

// An error shaped as execFileSync throws it for a gh call that failed.
const ghFailed = (stderr) => Object.assign(new Error(`Command failed: gh api repos/acme/widgets/actions/runners\n${stderr}`), { status: 1, stderr });
const OFFLINE = 'no online runner for self-hosted,light, which "Check" in ci.yml asks for: the repository\'s runner with those labels, box-1, is offline, so its checks would stay queued and no pull request of the run could merge, unless a runner outside the repository\'s list serves them; bring one online, or remove an offline runner the repository no longer uses';
const UNCARRIED = 'no runner of the repository carries self-hosted,light, which "Check" in ci.yml asks for, so a runner outside the repository\'s list, as its organization\'s, may serve it, and whether one is online was not checked';

test('runnerCheck: the repository\'s own runners with the labels all offline is a problem naming them and the stale registration; an online one, or hosted labels, are not', (t) => {
  const { root, tip } = repository(t, { 'ci.yml': SELF_HOSTED, 'hosted.yaml': HOSTED });
  const asked = [];
  const check = (runners, requiredChecks = ['Check']) => runnerCheck({ root, tip, repository: REPOSITORY, requiredChecks, facade: { runners: (repo, options) => (asked.push([repo, options]), runners) } });
  assert.deepEqual(check([runner('box-1', 'offline'), runner('other', 'online', ['self-hosted', 'heavy'])]), { problem: OFFLINE, notes: [], unchecked: [] });
  assert.deepEqual(asked.at(-1), ['acme/widgets', { host: 'github.com' }]);
  assert.deepEqual(check([runner('box-1', 'offline'), runner('box-2', 'online')]), { problem: null, notes: [], unchecked: [] }, 'one online runner is enough');
  assert.deepEqual(check([runner('Box', 'online', ['Self-Hosted', 'LIGHT'])]), { problem: null, notes: [], unchecked: [] }, 'labels compare in any case');
  // Only the hosted jobs required: the forge is never asked.
  const before = asked.length;
  assert.deepEqual(check([runner('box-1', 'offline')], ['Check build', 'lint']), { problem: null, notes: [], unchecked: [] });
  assert.equal(asked.length, before, 'no runner read for GitHub-hosted labels');
  // A forge that offers no read degrades to a note.
  const bare = runnerCheck({ root, tip, repository: REPOSITORY, requiredChecks: ['Check'], facade: {} });
  assert.match(bare.notes[0], /^this forge offers no runner read/u);
  assert.equal(bare.problem, null);
});

test('runnerCheck: labels no runner of the repository carries, as in the usual organization setup, are no problem and no note, only an unchecked line, from one forge call', (t) => {
  const { root, tip } = repository(t, { 'ci.yml': SELF_HOSTED });
  let calls = 0;
  const waits = [];
  const result = runnerCheck({ root, tip, repository: REPOSITORY, requiredChecks: ['Check'], pause: (ms) => waits.push(ms), facade: { runners: () => (calls += 1, [runner('other', 'offline', ['self-hosted', 'heavy'])]) } });
  assert.deepEqual(result, { problem: null, notes: [], unchecked: [UNCARRIED] });
  assert.deepEqual([calls, waits], [1, []], 'one read, and no pause');
  assert.doesNotMatch(UNCARRIED, /serves it either|no runner of its organization/u, 'it states only what it saw');
});

test('runnerCheck: a read the forge refuses blames access, and one it could not answer says so, each with gh\'s own reason', (t) => {
  const { root, tip } = repository(t, { 'ci.yml': SELF_HOSTED });
  const check = (error) => runnerCheck({ root, tip, repository: REPOSITORY, requiredChecks: ['Check'], facade: { runners: () => { throw error; } } });
  const refused = check(ghFailed('gh: Resource not accessible by integration (HTTP 403)\n'));
  assert.equal(refused.problem, null);
  assert.equal(refused.notes[0], 'the forge does not show this user the repository\'s runners (gh: Resource not accessible by integration (HTTP 403)), so whether a runner is online for self-hosted,light, which "Check" in ci.yml asks for was not checked; the read needs a user who administers the repository');
  for (const error of [ghFailed('gh: Server Error (HTTP 502)\n'), Object.assign(new Error('spawnSync gh ETIMEDOUT'), { code: 'ETIMEDOUT' })]) {
    const failed = check(error);
    assert.equal(failed.problem, null);
    assert.match(failed.notes[0], /^the forge could not list the repository's runners now \((gh: Server Error \(HTTP 502\)|spawnSync gh ETIMEDOUT)\), so whether a runner is online for self-hosted,light, .* was not checked; the next read asks again$/u);
    assert.doesNotMatch(failed.notes[0], /administers/u);
  }
});

test('runnerCheck: a workflow that runs on no change, as a release, is never asked after', (t) => {
  const release = SELF_HOSTED.replace('on: [pull_request]', 'on:\n  release:\n    types: [published]\n  workflow_dispatch:');
  const { root, tip } = repository(t, { 'release.yml': release });
  let asked = 0;
  const result = runnerCheck({ root, tip, repository: REPOSITORY, requiredChecks: ['Check'], facade: { runners: () => (asked += 1, [runner('box-1', 'offline')]) } });
  assert.deepEqual(result, { problem: null, notes: [], unchecked: [] });
  assert.equal(asked, 0);
});

test('runnerCheck: with a pause, a stop reads the runners again and stops only on what is still offline; a second read that fails is a note', (t) => {
  const { root, tip } = repository(t, { 'ci.yml': SELF_HOSTED });
  const reads = (...answers) => {
    const waits = [];
    let n = 0;
    const runners = () => {
      const answer = answers[Math.min(n++, answers.length - 1)];
      if (answer instanceof Error) throw answer;
      return answer;
    };
    const result = runnerCheck({ root, tip, repository: REPOSITORY, requiredChecks: ['Check'], pause: (ms) => waits.push(ms), facade: { runners } });
    return { result, waits, n };
  };
  const back = reads([runner('box-1', 'offline')], [runner('box-1', 'online')]);
  assert.deepEqual([back.result, back.waits, back.n], [{ problem: null, notes: [], unchecked: [] }, [REREAD_MS], 2], 'a runner back online after its restart');
  const gone = reads([runner('box-1', 'offline')]);
  assert.deepEqual([gone.result.problem, gone.waits, gone.n], [OFFLINE, [REREAD_MS], 2]);
  const unread = reads([runner('box-1', 'offline')], ghFailed('gh: Server Error (HTTP 502)\n'));
  assert.equal(unread.result.problem, null, 'one offline reading and a failed one never halt');
  assert.match(unread.result.notes[0], /^the forge could not list the repository's runners now \(gh: Server Error \(HTTP 502\)\), so whether a runner came back online for self-hosted,light, .*, which the first read found offline, was not checked/u);
  const two = repository(t, { 'ci.yml': `${SELF_HOSTED}  gpu:\n    name: Check gpu\n    runs-on: [self-hosted, gpu]\n` });
  const pools = [[runner('box-1', 'offline'), runner('gpu-1', 'online', ['self-hosted', 'gpu'])], [runner('box-1', 'online'), runner('gpu-1', 'offline', ['self-hosted', 'gpu'])]];
  const swapped = runnerCheck({ ...two, repository: REPOSITORY, requiredChecks: ['Check'], pause: () => {}, facade: { runners: () => pools.shift() } });
  assert.deepEqual(swapped, { problem: null, notes: [], unchecked: [] }, 'one pool back and another gone between the reads: each was offline once');
  const fine = reads([runner('box-1', 'online')]);
  assert.deepEqual([fine.waits, fine.n], [[], 1], 'no pause when nothing would stop');
});

// The fixture's config with `requiredChecks`, and a CI workflow committed on its base branch.
const withCi = (workflow = SELF_HOSTED, requiredChecks = ['Check']) => ({
  config: { github: { requiredChecks } },
  files: { '.github/workflows/ci.yml': workflow },
});

test('preflight blocks when no runner can serve a required job, naming the labels, and passes an online one or a refused read', (t) => {
  const fx = runFixture(t, { init: false, ...withCi() });
  fx.forge.runners = () => ([runner('box-1', 'offline')]);
  const blocked = fx.cmd(['preflight']);
  const line = blocked.out.find((each) => each.startsWith('blocker runners:'));
  assert.ok(line?.startsWith('blocker runners: no online runner for self-hosted,light, which "Check" in ci.yml asks for'), blocked.out.join('\n'));
  assert.match(line, /remove an offline runner the repository no longer uses \(setup: \S+#ci-runners\)$/u);
  assert.equal(blocked.exitCode, 1);
  // The forge's branch may move on between the reads: the checks are those of the commit whose workflow files are read.
  fx.serveConfig({ ...fx.committed, github: { ...fx.committed.github, requiredChecks: ['lint'] } });
  assert.ok(fx.cmd(['preflight']).out.includes(line), 'the pinned commit\'s checks');
  fx.serveConfig(fx.committed);
  fx.forge.runners = () => ([runner('box-1', 'online')]);
  const passed = fx.cmd(['preflight']).out;
  assert.ok(passed.includes('ok runners'), passed.join('\n'));
  assert.ok(!passed.some((each) => each.startsWith('blocker runners') || each.startsWith('note runners')));
  // A forge that cannot list the runners: a note, and no blocker.
  fx.forge.runners = () => { throw ghFailed('gh: Not Found (HTTP 404)\n'); };
  const unread = fx.cmd(['preflight']).out;
  assert.ok(unread.includes('ok runners'), unread.join('\n'));
  assert.match(unread.find((each) => each.startsWith('note runners:')) ?? '', /does not show this user the repository's runners \(gh: Not Found \(HTTP 404\)\)/u);
  // No runner of the repository carries the labels: the preflight notes what it did not check, and blocks nothing.
  fx.forge.runners = () => [];
  const uncarried = fx.cmd(['preflight']).out;
  assert.ok(uncarried.includes('ok runners'), uncarried.join('\n'));
  assert.ok(uncarried.includes(`note runners: ${UNCARRIED}`), uncarried.join('\n'));
  // Workflow files behind the forge's head may name runners CI no longer asks for: a note, and no runner read.
  fx.forge.runners = () => ([runner('box-1', 'offline')]);
  fx.forge.branchHead = () => 'f'.repeat(40);
  const behind = fx.cmd(['preflight']).out;
  assert.ok(behind.includes('ok runners'), behind.join('\n'));
  assert.match(behind.find((each) => each.startsWith('note runners:')) ?? '', /the local copy of main is not at the head the forge has, .* run `git fetch origin '\+refs\/heads\/main:refs\/remotes\/origin\/main'` and `git remote set-head origin -a`/u);
  // Git lets a branch name hold shell syntax, and a person pastes this command.
  const served = fx.forge.repository;
  fx.forge.repository = (...args) => ({ ...served(...args), default_branch: 'a$(id)\'b' });
  const named = fx.cmd(['preflight']).out.find((each) => each.startsWith('note runners:')) ?? '';
  assert.ok(named.includes("`git fetch origin '+refs/heads/a$(id)'\\''b:refs/remotes/origin/a$(id)'\\''b'`"), named);
});

test('preflight asks after no runner for a required job GitHub hosts, nor for one of a release-only workflow', (t) => {
  for (const workflow of [HOSTED, SELF_HOSTED.replace('on: [pull_request]', 'on: release')]) {
    const fx = runFixture(t, { init: false, ...withCi(workflow, ['Check']) });
    let asked = 0;
    fx.forge.runners = () => (asked += 1, ([runner('box-1', 'offline')]));
    const out = fx.cmd(['preflight']).out;
    assert.ok(out.includes('ok runners'), out.join('\n'));
    assert.equal(asked, 0);
  }
});

test('a start halts with the setup pointer when the runner stays offline on a second read, starts nothing, and starts when it comes back', (t) => {
  const fx = runFixture(t, withCi());
  fx.serveConfig({ ...fx.committed, github: { ...fx.committed.github, requiredChecks: ['lint'] } });
  fx.forge.runners = () => ([runner('box-1', 'offline')]);
  const waits = [];
  const halted = fx.cmd(['start', 'launch', 'ENG-1'], { pause: (ms) => waits.push(ms) });
  assert.equal(halted.exitCode, 1);
  assert.ok(halted.out[0]?.startsWith('halt no online runner for self-hosted,light, which "Check" in ci.yml asks for: the repository\'s runner with those labels, box-1, is offline'), JSON.stringify(halted));
  assert.match(halted.err[0], /^aidrian project start: halt: no online runner for self-hosted,light.*remove an offline runner the repository no longer uses; fix it, then start again \(setup: \S+#ci-runners\)$/u);
  assert.deepEqual(waits, [REREAD_MS]);
  assert.deepEqual(fx.claude.starts(), [], 'no session');
  assert.ok(!fx.rows().some((row) => row.event === 'start'), 'no start row: the issue is neither started nor parked');
  // Offline on the first read, back on the second, as after a runner's restart: the start goes on.
  let n = 0;
  fx.forge.runners = () => ([runner('box-1', n++ === 0 ? 'offline' : 'online')]);
  const started = fx.cmd(['start', 'launch', 'ENG-1']);
  assert.equal(started.exitCode, 0, started.err.join('\n'));
  assert.equal(n, 2);
  assert.equal(fx.claude.starts().length, 1);
});

test('a start the forge cannot list runners for goes on, with a note; one whose labels no runner of the repository carries goes on with none', (t) => {
  for (const [runners, note] of [[() => { throw ghFailed('gh: Server Error (HTTP 502)\n'); }, true], [() => [runner('org-box', 'online', ['self-hosted', 'heavy'])], false]]) {
    const fx = runFixture(t, withCi());
    let calls = 0;
    fx.forge.runners = () => (calls += 1, runners());
    const started = fx.cmd(['start', 'launch', 'ENG-1']);
    assert.equal(started.exitCode, 0, started.err.join('\n'));
    const lines = started.out.filter((each) => each.startsWith('note runners:'));
    if (note) assert.match(lines[0] ?? '', /could not list the repository's runners now \(gh: Server Error \(HTTP 502\)\)/u);
    else assert.deepEqual(lines, [], 'nothing wrong, nothing printed');
    assert.equal(calls, 1, 'one runner read');
    assert.equal(fx.claude.starts().length, 1);
  }
});
