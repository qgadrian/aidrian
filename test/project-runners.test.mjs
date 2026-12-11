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
import { queuedJobRows, runnerRows, workflowJobs } from '../plugins/aidrian/lib/forges/github-runners.mjs';
import { QUEUED_LONG_MS, REREAD_MS, requiredJob, runnerCheck } from '../plugins/aidrian/lib/project-runners.mjs';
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
  assert.equal(requiredJob({ id: 'test', name: null }, ['test (22)']), true, 'a nameless matrix job reports its id and its values');
  assert.equal(requiredJob({ id: 'lint', name: 'Lint' }, ['Check']), false);
  assert.equal(requiredJob({ id: 'check', name: 'Check' }, []), false);
  // A name of expressions alone says no text the check can know, so it matches no entry rather than every one.
  for (const name of ['${{ matrix.name }}', '${{ matrix.a }} ${{ matrix.b }}']) assert.equal(requiredJob({ id: 'deploy', name }, ['build', 'test (gpu)']), false, name);
  assert.equal(requiredJob({ id: 'deploy', name: '${{ matrix.os }} build' }, ['build']), true, 'its text between expressions still counts');
});

test('runnerRows reads GitHub\'s runner pages, and the adapter lists the repository\'s runners and its owner\'s kind on the pinned host', () => {
  const pages = [{ total_count: 2, runners: [{ id: 1, name: 'box-1', status: 'offline', labels: [{ name: 'self-hosted' }, { name: 'light' }] }] }, { runners: [{ id: 2, name: 'box-2', status: 'online', busy: true, labels: [{ name: 'self-hosted' }] }] }];
  assert.deepEqual(runnerRows(pages), [{ name: 'box-1', online: false, labels: ['self-hosted', 'light'] }, { name: 'box-2', online: true, labels: ['self-hosted'] }]);
  for (const [type, shared] of [['User', false], ['Organization', true]]) {
    const calls = [];
    const forge = createGithubForge({ cwd: '/repo', run: (args) => (calls.push(args), JSON.stringify(args.includes('--paginate') ? pages : { owner: { type } })) });
    const read = forge.runners('acme/widgets', { host: 'github.com' });
    assert.deepEqual([read.runners.map((each) => each.name), read.shared], [['box-1', 'box-2'], shared], type);
    assert.deepEqual(calls, [['api', '--hostname', 'github.com', 'repos/acme/widgets/actions/runners?per_page=100', '--paginate', '--slurp'], ['api', '--hostname', 'github.com', 'repos/acme/widgets']]);
  }
});

test('workflowJobs reads a workflow\'s triggers: only one that runs for a change a pull request waits on counts', () => {
  const job = '\njobs:\n  check:\n    name: Check\n    runs-on: [self-hosted, light]\n';
  const onChange = (on) => workflowJobs(`name: CI\n${on}${job}`)[0].onChange;
  for (const on of ['on: pull_request', 'on: [push, pull_request]', '"on": merge_group', 'on: { pull_request_target: { types: [opened] } }', 'on:\n  pull_request:\n    branches: [main]\n  workflow_dispatch:', 'on:\n  - release\n  - push', 'on: [\n    release,\n    pull_request\n  ]']) {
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

test('queuedJobRows keeps the long-queued jobs of a change\'s workflow runs of the files asked, and the adapter reads them', () => {
  const now = Date.parse('2026-12-01T12:00:00Z');
  const before = now - QUEUED_LONG_MS;
  const old = '2026-12-01T10:00:00Z';
  const CI = '.github/workflows/ci.yml';
  const workflowRuns = [
    { id: 1, event: 'pull_request', path: CI, created_at: old },
    { id: 2, event: 'release', path: CI, created_at: old },
    { id: 3, event: 'pull_request', path: '.github/workflows/other.yml', created_at: old },
    { id: 4, event: 'push', path: CI, created_at: '2026-12-01T11:55:00Z' },
  ];
  const jobs = {
    1: [{ status: 'queued', created_at: old, labels: ['self-hosted', 'light'] }, { status: 'in_progress', created_at: old, labels: ['ubuntu-latest'] }, { status: 'queued', created_at: '2026-12-01T11:59:00Z', labels: ['self-hosted', 'light'] }],
  };
  const read = [];
  const rows = queuedJobRows({ runs: workflowRuns, files: ['ci.yml'], before, jobsOf: (id) => (read.push(id), jobs[id] ?? []) });
  assert.deepEqual(rows, [{ labels: ['self-hosted', 'light'], file: 'ci.yml', since: old }]);
  assert.deepEqual(read, [1], 'a release run, another file, and a run too new are not read');
  const routes = [];
  const forge = createGithubForge({ cwd: '/repo', run: (args) => {
    routes.push(args[3]);
    if (args[3].endsWith('/jobs?per_page=100')) return JSON.stringify({ jobs: jobs[1] });
    return JSON.stringify({ workflow_runs: args[3].includes('status=queued') ? workflowRuns : [] });
  } });
  assert.deepEqual(forge.queuedJobs('acme/widgets', { host: 'github.com', files: ['ci.yml'], before }), rows);
  const prefix = 'repos/acme/widgets/actions';
  assert.deepEqual(routes, [`${prefix}/runs?status=queued&per_page=100`, `${prefix}/runs?status=in_progress&per_page=100`, `${prefix}/runs/1/jobs?per_page=100`]);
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

// A runner read of `runners` for a repository a personal account owns, unless `shared`.
const listed = (runners, shared = false) => ({ runners, shared });
// An error shaped as execFileSync throws it for a gh call that failed.
const ghFailed = (stderr) => Object.assign(new Error(`Command failed: gh api repos/acme/widgets/actions/runners\n${stderr}`), { status: 1, stderr });

test('runnerCheck: no online runner of a personal account\'s repository is a problem naming the labels and the stale registration; an online one, or hosted labels, are not', (t) => {
  const { root, tip } = repository(t, { 'ci.yml': SELF_HOSTED, 'hosted.yaml': HOSTED });
  const asked = [];
  const check = (runners, requiredChecks = ['Check']) => runnerCheck({ root, tip, repository: REPOSITORY, requiredChecks, facade: { runners: (repo, options) => (asked.push([repo, options]), runners) } });
  const offline = check(listed([runner('box-1', 'offline'), runner('other', 'online', ['self-hosted', 'heavy'])]));
  assert.equal(offline.problem, 'no online runner for self-hosted,light, which "Check" in ci.yml asks for: the repository\'s runner with those labels, box-1, is offline, and a repository a personal account owns has no runner of an organization to serve it, so its checks would stay queued and no pull request of the run could merge; bring one online, or remove an offline runner the repository no longer uses');
  assert.deepEqual(offline.notes, []);
  assert.deepEqual(asked.at(-1), ['acme/widgets', { host: 'github.com' }]);
  assert.match(check(listed([])).problem, /: no runner of the repository carries them, and a repository a personal account owns .*; register a runner with those labels$/u);
  assert.deepEqual(check(listed([runner('box-1', 'offline'), runner('box-2', 'online')])), { problem: null, notes: [] }, 'one online runner is enough');
  assert.deepEqual(check(listed([runner('Box', 'online', ['Self-Hosted', 'LIGHT'])])), { problem: null, notes: [] }, 'labels compare in any case');
  // Only the hosted jobs required: the forge is never asked.
  const before = asked.length;
  assert.deepEqual(check(listed([runner('box-1', 'offline')]), ['Check build', 'lint']), { problem: null, notes: [] });
  assert.equal(asked.length, before, 'no runner read for GitHub-hosted labels');
  // A forge that offers no read degrades to a note.
  const bare = runnerCheck({ root, tip, repository: REPOSITORY, requiredChecks: ['Check'], facade: {} });
  assert.match(bare.notes[0], /^this forge offers no runner read/u);
  assert.equal(bare.problem, null);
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

test('runnerCheck: for an organization\'s repository, no online runner of its own is a note until a job asking for those labels waits queued long', (t) => {
  const { root, tip } = repository(t, { 'ci.yml': SELF_HOSTED });
  const now = Date.parse('2026-12-01T12:00:00Z');
  const asked = [];
  const check = (queuedJobs) => runnerCheck({ root, tip, repository: REPOSITORY, requiredChecks: ['Check'], now, facade: { runners: () => listed([runner('box-1', 'offline')], true), ...(queuedJobs ? { queuedJobs: (repo, options) => (asked.push([repo, options]), queuedJobs()) } : {}) } });
  const quiet = check(() => []);
  assert.equal(quiet.problem, null);
  assert.deepEqual(quiet.notes, ['no online runner of the repository for self-hosted,light, which "Check" in ci.yml asks for: the repository\'s runner with those labels, box-1, is offline; a runner of its organization may serve it, so the run stops on it only once a job that asks for those labels waits queued over 30 minutes; if none serves it, bring one online, or remove an offline runner the repository no longer uses']);
  assert.deepEqual(asked.at(-1), ['acme/widgets', { host: 'github.com', files: ['ci.yml'], before: now - QUEUED_LONG_MS }]);
  const stuck = check(() => [{ labels: ['self-hosted', 'Light'], file: 'ci.yml', since: '2026-12-01T10:00:00Z' }]);
  assert.equal(stuck.problem, 'no online runner for self-hosted,light, which "Check" in ci.yml asks for: the repository\'s runner with those labels, box-1, is offline, and a job that asks for them has waited queued since 2026-12-01T10:00:00Z in ci.yml, so no runner of its organization serves it either, so its checks would stay queued and no pull request of the run could merge; bring one online, or remove an offline runner the repository no longer uses');
  assert.equal(check(() => [{ labels: ['self-hosted', 'heavy'], file: 'ci.yml', since: '2026-12-01T10:00:00Z' }]).problem, null, 'a job queued on other labels');
  const unread = check(() => { throw ghFailed('gh: Server Error (HTTP 500)\n'); });
  assert.equal(unread.problem, null);
  assert.match(unread.notes[0], /^the forge could not list the repository's queued jobs now \(gh: Server Error \(HTTP 500\)\), so whether a job waits queued on a runner for self-hosted,light was not checked/u);
  assert.match(check(null).notes[0], /^this forge offers no queued-job read/u);
});

test('runnerCheck: a workflow that runs on no change, as a release, is never asked after', (t) => {
  const release = SELF_HOSTED.replace('on: [pull_request]', 'on:\n  release:\n    types: [published]\n  workflow_dispatch:');
  const { root, tip } = repository(t, { 'release.yml': release });
  let asked = 0;
  const result = runnerCheck({ root, tip, repository: REPOSITORY, requiredChecks: ['Check'], facade: { runners: () => (asked += 1, listed([runner('box-1', 'offline')])) } });
  assert.deepEqual(result, { problem: null, notes: [] });
  assert.equal(asked, 0);
});

test('runnerCheck: with a pause, a stop reads the runners again and stops only on what is still offline', (t) => {
  const { root, tip } = repository(t, { 'ci.yml': SELF_HOSTED });
  const reads = (...answers) => {
    const waits = [];
    let n = 0;
    const result = runnerCheck({ root, tip, repository: REPOSITORY, requiredChecks: ['Check'], pause: (ms) => waits.push(ms), facade: { runners: () => answers[Math.min(n++, answers.length - 1)] } });
    return { result, waits, n };
  };
  const back = reads(listed([runner('box-1', 'offline')]), listed([runner('box-1', 'online')]));
  assert.deepEqual([back.result, back.waits, back.n], [{ problem: null, notes: [] }, [REREAD_MS], 2], 'a runner back online after its restart');
  const gone = reads(listed([runner('box-1', 'offline')]));
  assert.match(gone.result.problem ?? '', /^no online runner for self-hosted,light/u);
  assert.deepEqual([gone.waits, gone.n], [[REREAD_MS], 2]);
  const fine = reads(listed([runner('box-1', 'online')]));
  assert.deepEqual([fine.waits, fine.n], [[], 1], 'no pause when nothing would stop');
});

// The fixture's config with `requiredChecks`, and a CI workflow committed on its base branch.
const withCi = (workflow = SELF_HOSTED, requiredChecks = ['Check']) => ({
  config: { github: { requiredChecks } },
  files: { '.github/workflows/ci.yml': workflow },
});

test('preflight blocks when no runner can serve a required job, naming the labels, and passes an online one or a refused read', (t) => {
  const fx = runFixture(t, { init: false, ...withCi() });
  fx.forge.runners = () => listed([runner('box-1', 'offline')]);
  const blocked = fx.cmd(['preflight']);
  const line = blocked.out.find((each) => each.startsWith('blocker runners:'));
  assert.ok(line?.startsWith('blocker runners: no online runner for self-hosted,light, which "Check" in ci.yml asks for'), blocked.out.join('\n'));
  assert.match(line, /remove an offline runner the repository no longer uses \(setup: \S+#ci-runners\)$/u);
  assert.equal(blocked.exitCode, 1);
  fx.forge.runners = () => listed([runner('box-1', 'online')]);
  const passed = fx.cmd(['preflight']).out;
  assert.ok(passed.includes('ok runners'), passed.join('\n'));
  assert.ok(!passed.some((each) => each.startsWith('blocker runners') || each.startsWith('note runners')));
  // A forge that cannot list the runners: a note, and no blocker.
  fx.forge.runners = () => { throw ghFailed('gh: Not Found (HTTP 404)\n'); };
  const unread = fx.cmd(['preflight']).out;
  assert.ok(unread.includes('ok runners'), unread.join('\n'));
  assert.match(unread.find((each) => each.startsWith('note runners:')) ?? '', /does not show this user the repository's runners \(gh: Not Found \(HTTP 404\)\)/u);
});

test('preflight asks after no runner for a required job GitHub hosts, nor for one of a release-only workflow', (t) => {
  for (const workflow of [HOSTED, SELF_HOSTED.replace('on: [pull_request]', 'on: release')]) {
    const fx = runFixture(t, { init: false, ...withCi(workflow, ['Check']) });
    let asked = 0;
    fx.forge.runners = () => (asked += 1, listed([runner('box-1', 'offline')]));
    const out = fx.cmd(['preflight']).out;
    assert.ok(out.includes('ok runners'), out.join('\n'));
    assert.equal(asked, 0);
  }
});

test('a start halts with the setup pointer when the runner stays offline on a second read, starts nothing, and starts when it comes back', (t) => {
  const fx = runFixture(t, withCi());
  fx.forge.runners = () => listed([runner('box-1', 'offline')]);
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
  fx.forge.runners = () => listed([runner('box-1', n++ === 0 ? 'offline' : 'online')]);
  const started = fx.cmd(['start', 'launch', 'ENG-1']);
  assert.equal(started.exitCode, 0, started.err.join('\n'));
  assert.equal(n, 2);
  assert.equal(fx.claude.starts().length, 1);
});

test('a start the forge cannot list runners for goes on, with a note', (t) => {
  const fx = runFixture(t, withCi());
  fx.forge.runners = () => { throw ghFailed('gh: Server Error (HTTP 502)\n'); };
  const started = fx.cmd(['start', 'launch', 'ENG-1']);
  assert.equal(started.exitCode, 0, started.err.join('\n'));
  assert.match(started.out.find((each) => each.startsWith('note runners:')) ?? '', /could not list the repository's runners now \(gh: Server Error \(HTTP 502\)\)/u);
  assert.equal(fx.claude.starts().length, 1);
});
