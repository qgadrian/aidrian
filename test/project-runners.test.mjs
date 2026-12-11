// The runner check of a project run (lib/project-runners.mjs): the preflight blocks, and a start halts, when every
// self-hosted runner of the repository that carries the labels a required CI job asks for is offline, since that job's
// checks would stay queued for good. A runner GitHub hosts is never asked after, and a forge that cannot list the
// runners gives a note, never a block. The fixture is test/project-start-fixture.mjs.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createGithubForge } from '../plugins/aidrian/lib/forges/github.mjs';
import { runnerRows, workflowJobs } from '../plugins/aidrian/lib/forges/github-runners.mjs';
import { requiredJob, runnerCheck } from '../plugins/aidrian/lib/project-runners.mjs';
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
});

test('runnerRows reads GitHub\'s runner pages, and the adapter lists the repository\'s runners on the pinned host', () => {
  const pages = [{ total_count: 2, runners: [{ id: 1, name: 'box-1', status: 'offline', labels: [{ name: 'self-hosted' }, { name: 'light' }] }] }, { runners: [{ id: 2, name: 'box-2', status: 'online', busy: true, labels: [{ name: 'self-hosted' }] }] }];
  assert.deepEqual(runnerRows(pages), [{ name: 'box-1', online: false, labels: ['self-hosted', 'light'] }, { name: 'box-2', online: true, labels: ['self-hosted'] }]);
  const calls = [];
  const forge = createGithubForge({ cwd: '/repo', run: (args) => (calls.push(args), JSON.stringify(pages)) });
  assert.deepEqual(forge.runners('acme/widgets', { host: 'github.com' }).map((each) => each.name), ['box-1', 'box-2']);
  assert.deepEqual(calls, [['api', '--hostname', 'github.com', 'repos/acme/widgets/actions/runners?per_page=100', '--paginate', '--slurp']]);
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

test('runnerCheck: the only matching runner offline is a problem naming the labels; an online one, or hosted labels, are not', (t) => {
  const { root, tip } = repository(t, { 'ci.yml': SELF_HOSTED, 'hosted.yaml': HOSTED });
  const asked = [];
  const check = (runners, requiredChecks = ['Check']) => runnerCheck({ root, tip, repository: REPOSITORY, requiredChecks, facade: { runners: (repo, options) => (asked.push([repo, options]), typeof runners === 'function' ? runners() : runners) } });
  const offline = check([runner('box-1', 'offline'), runner('other', 'online', ['self-hosted', 'heavy'])]);
  assert.equal(offline.problem, 'no online runner for self-hosted,light, which "Check" in ci.yml asks for: the repository\'s runner with those labels, box-1, is offline, so its checks would stay queued and no pull request of the run could merge; bring one online');
  assert.deepEqual(offline.notes, []);
  assert.deepEqual(asked.at(-1), ['acme/widgets', { host: 'github.com' }]);
  assert.deepEqual(check([runner('box-1', 'offline'), runner('box-2', 'online')]), { problem: null, notes: [] }, 'one online runner is enough');
  assert.deepEqual(check([runner('Box', 'online', ['Self-Hosted', 'LIGHT'])]), { problem: null, notes: [] }, 'labels compare in any case');
  // Only the hosted jobs required: the forge is never asked.
  const before = asked.length;
  assert.deepEqual(check([runner('box-1', 'offline')], ['Check build', 'lint']), { problem: null, notes: [] });
  assert.equal(asked.length, before, 'no runner read for GitHub-hosted labels');
  // No runner of the repository carries the labels: an organization's may, so a note.
  const none = check([runner('other', 'offline', ['self-hosted', 'heavy'])]);
  assert.equal(none.problem, null);
  assert.match(none.notes[0], /^no runner of the repository carries self-hosted,light, which "Check" in ci\.yml asks for, so a runner of its organization serves it/u);
  // A forge that cannot answer, or offers no read, degrades to a note.
  const refused = check(() => { throw new Error('gh: Resource not accessible by integration (HTTP 403)'); });
  assert.equal(refused.problem, null);
  assert.match(refused.notes[0], /^the forge cannot list the repository's runners \(gh: Resource not accessible by integration \(HTTP 403\)\), so whether a runner is online for self-hosted,light, .* was not checked/u);
  const bare = runnerCheck({ root, tip, repository: REPOSITORY, requiredChecks: ['Check'], facade: {} });
  assert.match(bare.notes[0], /^this forge offers no runner read/u);
  assert.equal(bare.problem, null);
});

// The fixture's config with `requiredChecks`, and a CI workflow committed on its base branch.
const withCi = (workflow = SELF_HOSTED, requiredChecks = ['Check']) => ({
  config: { github: { requiredChecks } },
  files: { '.github/workflows/ci.yml': workflow },
});

test('preflight blocks when the only matching runner is offline, naming the labels, and passes an online one', (t) => {
  const fx = runFixture(t, { init: false, ...withCi() });
  fx.forge.runners = () => [runner('box-1', 'offline')];
  const blocked = fx.cmd(['preflight']);
  const line = blocked.out.find((each) => each.startsWith('blocker runners:'));
  assert.ok(line?.startsWith('blocker runners: no online runner for self-hosted,light, which "Check" in ci.yml asks for'), blocked.out.join('\n'));
  assert.match(line, /\(setup: \S+#ci-runners\)$/u);
  assert.equal(blocked.exitCode, 1);
  fx.forge.runners = () => [runner('box-1', 'online')];
  const passed = fx.cmd(['preflight']).out;
  assert.ok(passed.includes('ok runners'), passed.join('\n'));
  assert.ok(!passed.some((each) => each.startsWith('blocker runners') || each.startsWith('note runners')));
  // A forge that cannot list the runners: a note, and no blocker.
  fx.forge.runners = () => { throw new Error('gh: Not Found (HTTP 404)'); };
  const unread = fx.cmd(['preflight']).out;
  assert.ok(unread.includes('ok runners'), unread.join('\n'));
  assert.match(unread.find((each) => each.startsWith('note runners:')) ?? '', /cannot list the repository's runners \(gh: Not Found \(HTTP 404\)\)/u);
});

test('preflight asks after no runner for a required job GitHub hosts', (t) => {
  const fx = runFixture(t, { init: false, ...withCi(HOSTED, ['Check']) });
  let asked = 0;
  fx.forge.runners = () => (asked += 1, [runner('box-1', 'offline')]);
  const out = fx.cmd(['preflight']).out;
  assert.ok(out.includes('ok runners'), out.join('\n'));
  assert.equal(asked, 0);
});

test('a start halts naming the labels when the only matching runner is offline, starts nothing, and starts with one online', (t) => {
  const fx = runFixture(t, withCi());
  fx.forge.runners = () => [runner('box-1', 'offline')];
  const halted = fx.cmd(['start', 'launch', 'ENG-1']);
  assert.equal(halted.exitCode, 1);
  assert.ok(halted.out[0]?.startsWith('halt no online runner for self-hosted,light, which "Check" in ci.yml asks for: the repository\'s runner with those labels, box-1, is offline'), JSON.stringify(halted));
  assert.match(halted.err[0], /^aidrian project start: halt: no online runner for self-hosted,light/u);
  assert.deepEqual(fx.claude.starts(), [], 'no session');
  assert.ok(!fx.rows().some((row) => row.event === 'start'), 'no start row: the issue is neither started nor parked');
  fx.forge.runners = () => [runner('box-1', 'online')];
  const started = fx.cmd(['start', 'launch', 'ENG-1']);
  assert.equal(started.exitCode, 0, started.err.join('\n'));
  assert.equal(fx.claude.starts().length, 1);
});

test('a start the forge cannot list runners for goes on, with a note', (t) => {
  const fx = runFixture(t, withCi());
  fx.forge.runners = () => { throw new Error('gh: Server Error (HTTP 502)'); };
  const started = fx.cmd(['start', 'launch', 'ENG-1']);
  assert.equal(started.exitCode, 0, started.err.join('\n'));
  assert.match(started.out.find((each) => each.startsWith('note runners:')) ?? '', /cannot list the repository's runners \(gh: Server Error \(HTTP 502\)\)/u);
  assert.equal(fx.claude.starts().length, 1);
});
