import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

const ROOT = path.resolve(import.meta.dirname, '..');

// .github/workflows/ci.yml, read as YAML.
async function ciWorkflow() {
  const { parse } = await import('yaml');
  return parse(readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8'));
}

// The `Check (Node N)` names this repository's .aidrian/config.json requires.
function requiredCheckNames() {
  const config = JSON.parse(readFileSync(path.join(ROOT, '.aidrian/config.json'), 'utf8'));
  return config.github.requiredChecks.filter((name) => /^Check \(Node \d+\)$/u.test(name));
}

// The `Tests (Node N, S/T)` names it requires, T being however many shards the matrix runs: the shards that run the
// suite, named in their own right rather than waited for through the aggregator, so the list changes when either axis of
// the matrix changes and this test says so. It changed from two shards to six under PR #1191, which is why it is written
// with no count in it.
function requiredTestNames() {
  const config = JSON.parse(readFileSync(path.join(ROOT, '.aidrian/config.json'), 'utf8'));
  return config.github.requiredChecks.filter((name) => name.startsWith('Tests ('));
}

// A job's name with ${{ matrix.<key> }} replaced from `values`.
const expand = (name, values) => name.replace(/\$\{\{\s*matrix\.(\w+)\s*\}\}/gu, (_, key) => String(values[key]));

// Every check name this repository's workflows report on a pull request: each job's name over every combination of its
// matrix, from both workflows that run on one. These are the names `aidrian pr checks` judges, required or not: the
// aggregator waits for the static checks, so they are reported without being named in github.requiredChecks.
async function reportedCheckNames() {
  const { parse } = await import('yaml');
  const files = ['.github/workflows/ci.yml', '.github/workflows/pr-title.yml'];
  return files.flatMap((file) => Object.values(parse(readFileSync(path.join(ROOT, file), 'utf8')).jobs).flatMap((job) => {
    const matrix = job.strategy?.matrix ?? {};
    const sets = Object.keys(matrix).reduce((all, key) => all.flatMap((set) => matrix[key].map((value) => ({ ...set, [key]: value }))), [{}]);
    return sets.map((values) => expand(job.name, values));
  }));
}

// Every result GitHub gives a needed job.
const RESULTS = ['success', 'failure', 'cancelled', 'skipped'];

// Each way to give every name one of RESULTS: 4 ** names.length objects.
const combinations = (names) => names.reduce((sets, name) => sets.flatMap((set) => RESULTS.map((result) => ({ ...set, [name]: result }))), [{}]);

// The names of a job's records: its upload step's name over every combination of its matrix.
function recordNames(job) {
  const upload = job.steps.find((step) => /^actions\/upload-artifact@/u.test(step.uses ?? ''));
  const { matrix } = job.strategy;
  const sets = Object.keys(matrix).reduce((all, key) => all.flatMap((set) => matrix[key].map((value) => ({ ...set, [key]: value }))), [{}]);
  return sets.map((values) => expand(upload.with.name, values));
}

test('one Node version of the matrix runs the tests with git answering every fixture call', async () => {
  const { test: job } = (await ciWorkflow()).jobs;
  const [, node] = /^\$\{\{ matrix\.node == (\d+) && 'real' \|\| 'quick' \}\}$/u.exec(job.steps.find((step) => /npm test/u.test(step.run ?? '')).env.AIDRIAN_TEST_GIT) ?? [];
  assert.ok(job.strategy.matrix.node.includes(Number(node)), `the matrix runs Node ${node}`);
});

test('Check (Node N) waits for every other job, and passes only when every one succeeded and left its record', async (t) => {
  const { jobs } = await ciWorkflow();
  const { check } = jobs;
  const others = Object.keys(jobs).filter((id) => id !== 'check');
  assert.deepEqual([...check.needs].sort(), others.sort(), 'check needs every other job');
  assert.equal(check.if, 'always()', 'a failed or cancelled job fails check instead of skipping it');
  assert.deepEqual(check.permissions, {}, 'check reads results and records only, with no token');
  assert.equal(check.steps.length, 2);
  const step = check.steps[1];
  const variables = others.map((id) => {
    const variable = Object.entries(step.env ?? {}).find(([, value]) => value === `\${{ needs.${id}.result }}`)?.[0];
    assert.ok(variable, `the step reads needs.${id}.result through env`);
    return variable;
  });
  // The step names shell: bash, so GitHub runs its body as below; with no shell it runs bash -e, without pipefail.
  assert.equal(step.shell, 'bash', 'the step runs with shell: bash');
  // Every record, as the download step leaves them: each in a folder of its own name.
  const passed = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-ci-records-')));
  t.after(() => rmSync(passed, { recursive: true, force: true }));
  const records = step.env.RECORDS.split(/\s+/u);
  const record = (name) => path.join(passed, name, 'passed');
  for (const name of records) {
    mkdirSync(path.dirname(record(name)));
    writeFileSync(record(name), 'passed\n');
  }
  const run = (results) => spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', step.run], { env: { PATH: process.env.PATH, ...results, PASSED: passed, RECORDS: step.env.RECORDS }, encoding: 'utf8' });
  for (const results of combinations(variables)) {
    const ran = run(results);
    const passes = Object.values(results).every((result) => result === 'success');
    assert.equal(ran.status, passes ? 0 : 1, `${JSON.stringify(results)}: ${ran.stdout}${ran.stderr}`);
  }
  // A result of success with one record missing, as a job cancelled before a runner took it leaves it, fails the check.
  const succeeded = Object.fromEntries(variables.map((variable) => [variable, 'success']));
  for (const name of records) {
    rmSync(record(name));
    const ran = run(succeeded);
    assert.equal(ran.status, 1, `${name}: ${ran.stdout}${ran.stderr}`);
    assert.match(ran.stdout, new RegExp(`^No record of ${name}: that job did not pass, or never ran\\.$`, 'mu'));
    writeFileSync(record(name), 'passed\n');
  }
});

test('every other job uploads its record last, only when every step before it passed, and Check looks for each', async () => {
  const { jobs } = await ciWorkflow();
  const others = Object.keys(jobs).filter((id) => id !== 'check');
  const expected = others.flatMap((id) => {
    const { steps } = jobs[id];
    const [write, upload] = steps.slice(-2);
    assert.match(upload.uses ?? '', /^actions\/upload-artifact@/u, `${id}: the last step uploads the record`);
    assert.equal(steps.filter((each) => each.uses === upload.uses).length, 1, `${id}: one record`);
    assert.equal(write.run?.trim(), 'echo passed > "$RUNNER_TEMP/passed"', `${id}: the step before writes it`);
    assert.equal(upload.with.path, '${{ runner.temp }}/passed', id);
    assert.equal(upload.with['if-no-files-found'], 'error', id);
    // GitHub reruns a job up to 30 days after its run, and a partial rerun's Check reads the earlier jobs' records.
    assert.ok(upload.with['retention-days'] >= 30, `${id}: its record outlives the 30 days a failed job can be rerun in`);
    for (const step of steps) {
      assert.equal(step.if, undefined, `${id}: ${step.name} runs only when every step before it passed`);
      assert.equal(step['continue-on-error'], undefined, `${id}: ${step.name} fails its job when it fails`);
    }
    assert.equal(jobs[id]['continue-on-error'], undefined, id);
    return recordNames(jobs[id]);
  });
  assert.equal(new Set(expected).size, expected.length, 'every record has a name of its own');
  assert.ok(expected.every((name) => name.startsWith('passed-')), 'the download pattern matches every record');
  const [download, verify] = jobs.check.steps;
  assert.match(download.uses ?? '', /^actions\/download-artifact@/u);
  assert.deepEqual(download.with, { pattern: 'passed-*', path: verify.env.PASSED }, 'each record in a folder of its own name, where the check looks');
  assert.deepEqual(verify.env.RECORDS.split(/\s+/u).sort(), expected.sort(), 'the check looks for every record, and only those');
});

test('npm run check is the static checks and the tests, and CI runs the same two', async () => {
  const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts.check, 'npm run check:static && npm test');
  const { jobs } = await ciWorkflow();
  const runs = jobs.static.steps.filter((step) => step.run !== undefined).map((step) => step.run.trim());
  const work = runs.filter((run) => run !== 'npm ci' && run !== 'echo passed > "$RUNNER_TEMP/passed"');
  assert.deepEqual(work, ['npm run check:static'], 'static runs npm run check:static, once, then writes its record');
  assert.ok(jobs.test.steps.some((step) => /^npm test -- /u.test(step.run ?? '')), 'test runs npm test');
});

test('the Check names over matrix.node are the Check (Node N) checks .aidrian/config.json requires', async () => {
  const { jobs } = await ciWorkflow();
  const names = jobs.check.strategy.matrix.node.map((node) => expand(jobs.check.name, { node }));
  assert.deepEqual(names.sort(), requiredCheckNames().sort());
  for (const id of Object.keys(jobs)) assert.deepEqual(jobs[id].strategy.matrix.node, jobs.check.strategy.matrix.node, `${id} runs every Node version`);
});

test('every Tests shard of the matrix is a check .aidrian/config.json requires by name', async () => {
  const { jobs } = await ciWorkflow();
  const { matrix } = jobs.test.strategy;
  const names = matrix.node.flatMap((node) => matrix.shard.map((shard) => expand(jobs.test.name, { node, shard })));
  // A shard added to either axis is a check nothing waits for until it is named here: that drift is the point of naming them.
  assert.deepEqual(names.sort(), requiredTestNames().sort(), 'name every shard in github.requiredChecks, as the forge reports it');
});

// A non-empty github.conditionalChecks that no context matches is the closed position, no check may skip, and it holds
// because `includes` never matches it (pr-checks.mjs:66). Nothing in the config declares that, so this repository's own
// entries are asserted against the names its workflows report rather than trusted: an entry a check name contains would
// let that one check skip while the project check stays silent, since its line fires on an empty list, not on a
// permissive one. The angle-bracket shape is what makes a match impossible, and a job name cannot grow into it, since
// GitHub reports the name the workflow's own text gives (docs/config.md, github.conditionalChecks).
test('no check name this repository reports can contain a conditionalChecks sentinel', async () => {
  const names = await reportedCheckNames();
  assert.ok(names.length > 0, 'the workflows name the checks the forge reports');
  for (const name of names) assert.doesNotMatch(name, /[<>]/u, `${name} carries an angle bracket, so a sentinel could match it`);
  const { conditionalChecks = [] } = JSON.parse(readFileSync(path.join(ROOT, '.aidrian/config.json'), 'utf8')).github;
  for (const entry of conditionalChecks) {
    const matched = names.filter((name) => name.includes(entry));
    assert.deepEqual(matched, [], `github.conditionalChecks ${JSON.stringify(entry)} lets ${matched.join(', ')} skip`);
  }
});

test('the test shards are 1..N, and N is the total in the job name and in --test-shard', async () => {
  const { jobs } = await ciWorkflow();
  const { test: tests } = jobs;
  const shards = tests.strategy.matrix.shard;
  const total = shards.length;
  assert.deepEqual(shards, Array.from({ length: total }, (_, at) => at + 1));
  assert.match(tests.name, new RegExp(`\\$\\{\\{ matrix\\.shard \\}\\}/${total}\\)$`, 'u'), 'the job name carries the total');
  const runs = tests.steps.filter((step) => /--test-shard/u.test(step.run ?? ''));
  assert.equal(runs.length, 1);
  assert.equal(runs[0].env?.SHARD, '${{ matrix.shard }}');
  assert.match(runs[0].run, new RegExp(`^npm test -- --test-shard="\\$SHARD/${total}"$`, 'u'));
});

test('one shard verifies OpenCode before extraction and requires a real pass, not a skip', async (t) => {
  const { jobs } = await ciWorkflow();
  const { steps, strategy: { matrix } } = jobs.test;
  const [step] = steps.filter((each) => each.run?.includes('opencode-linux'));
  assert.equal(step.shell, 'bash');
  assert.deepEqual(step.env, { NODE: '${{ matrix.node }}', SHARD: '${{ matrix.shard }}' });
  const url = 'https://github.com/anomalyco/opencode/releases/download/v2.6.6/opencode-linux-x64-baseline.tar.gz';
  const digest = '66c939505a2f03124afbe472501be419ab12c41458563ae09932c8bc6aa5072e';
  assert.ok(step.run.includes(url));
  assert.ok(step.run.includes(digest));
  const dir = mkdtempSync(path.join(tmpdir(), 'host-step-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const name = "OpenCode loads the plugin folder as a package from its config, and the bridge's setup runs";
  mkdirSync(path.join(dir, 'test'));
  writeFileSync(path.join(dir, 'test/hosts.test.mjs'), `
    import test from 'node:test';
    import assert from 'node:assert/strict';
    import { readFileSync } from 'node:fs';
    const mode = process.env.MODE;
    test(mode === 'missing' ? 'unrelated' : ${JSON.stringify(name)}, {
      skip: mode === 'skip', todo: mode === 'todo',
    }, () => {
      const first = process.env.PATH.split(':')[0];
      assert.equal(first, process.env.EXTRACTED);
      assert.equal(readFileSync(first + '/opencode', 'utf8'), 'fixture');
      if (mode === 'fail') throw Error('registration failed');
      if (mode === 'late') process.exitCode = 1;
    });
  `);
  const stubs = `
    curl() {
      [[ $# == 6 && $4 == -o && $5 == "$bin/host.tar.gz" && $6 == "${url}" ]] || return 41
      archive=$5
      printf fixture > "$archive"
      echo download
    }
    sha256sum() {
      # Read through EOF, preserving final newlines and rejecting embedded NULs.
      IFS= read -r -d '' manifest && return 42
      [[ $# == 1 && $1 == --check && $manifest == "${digest}  $archive"$'\\n' ]] || return 42
      [[ -f "$archive" && $(<"$archive") == fixture ]] || return 42
      echo verify
      return "$INVALID"
    }
    tar() {
      [[ $# == 4 && $1 == -xzf && $2 == "$archive" && $3 == -C && $4 == "$bin" ]] || return 43
      echo extract
      export EXTRACTED="$4"
      printf %s "$(<"$2")" > "$4/opencode"
      chmod +x "$4/opencode"
    }
  `;
  // process-proof: run the workflow's Bash pipelines so checksum failures and late TAP failures propagate.
  const run = (NODE, SHARD, overrides = {}, script = step.run) => spawnSync('bash', ['-eo', 'pipefail', '-c', stubs + script], {
    cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH, TMPDIR: dir, NODE, SHARD, INVALID: 0, ...overrides },
  });
  const selected = [];
  for (const node of matrix.node) for (const shard of matrix.shard) {
    // process-proof: only the selected matrix pair may reach the synthetic registration test.
    const result = run(node, shard);
    assert.equal(result.status, 0, result.stderr + result.stdout);
    if (!result.stdout) continue;
    selected.push([node, shard]);
    assert.ok(result.stdout.startsWith('download\nverify\nextract\nTAP version 13\n'));
    assert.ok(result.stdout.includes(`ok 1 - ${name}\n`));
  }
  assert.deepEqual(selected, [[24, 1]]);
  for (const [from, to, status, trace] of [
    ['-o "$bin/host.tar.gz"', '-o "$bin/other.tar.gz"', 41, ''],
    ['sha256sum --check', 'sha256sum', 42, 'download\n'],
    [digest, '0'.repeat(64), 42, 'download\n'],
    ['  $bin/host.tar.gz', '  $bin/other.tar.gz', 42, 'download\n'],
    ['-xzf "$bin/host.tar.gz"', '-xzf "$bin/other.tar.gz"', 43, 'download\nverify\n'],
    ['-C "$bin"', '-C "$TMPDIR"', 43, 'download\nverify\n'],
  ]) {
    // process-proof: a broken archive link must stop at its own shell command, before extraction or Node.
    const result = run(24, 1, {}, step.run.replace(from, to));
    assert.deepEqual([result.status, result.stdout], [status, trace], `${to}: ${result.stderr}`);
  }
  // process-proof: even a correctly addressed archive cannot reach tar after checksum rejection.
  const invalid = run(24, 1, { INVALID: 1 });
  assert.equal(invalid.status, 1);
  assert.equal(invalid.stdout, 'download\nverify\n');
  for (const MODE of ['missing', 'skip', 'todo', 'fail', 'late']) {
    // process-proof: exercise the TAP filter and pipeline exit separately for each unsuccessful registration.
    const result = run(24, 1, { MODE });
    assert.ok(result.stdout.startsWith('download\nverify\nextract\nTAP version 13\n'), MODE);
    assert.notEqual(result.status, 0, `${MODE}: ${result.stdout}`);
    if (MODE === 'late') assert.ok(result.stdout.includes(`ok 1 - ${name}\n`), 'tee cannot hide a later failure');
  }
});

test('ci.yml pins every action by its commit, keeps no credentials, and puts no expression in a run: body', async () => {
  const { jobs } = await ciWorkflow();
  for (const [id, job] of Object.entries(jobs)) {
    for (const step of job.steps) {
      const label = `${id}: ${step.name}`;
      assert.doesNotMatch(step.run ?? '', /\$\{\{/u, label);
      if (!step.uses) continue;
      assert.match(step.uses, /^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/u, `${label}: pinned by commit`);
      if (/^actions\/checkout@/u.test(step.uses)) assert.equal(step.with?.['persist-credentials'], false, label);
    }
  }
});
