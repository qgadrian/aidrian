import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { loadConfig } from '../plugins/aidrian/lib/config.mjs';
import { findProject } from '../plugins/aidrian/lib/project.mjs';
import { projectCommand } from '../plugins/aidrian/lib/project-run-cli.mjs';
import { belowTopProblem } from '../plugins/aidrian/lib/project-start.mjs';
import { initRun, runFolder } from '../plugins/aidrian/lib/project-run.mjs';
import { markPending } from '../plugins/aidrian/lib/unattended-mark.mjs';
import { usageLines } from '../plugins/aidrian/lib/usage.mjs';
import { SKIP_REQUIRES } from '../scripts/run-failures.mjs';
import { cliCall } from './cli-call.mjs';
import { recordIssue } from './project-start-fixture.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const EXAMPLE = path.join(ROOT, 'examples/consumer');
const CLI = path.join(ROOT, 'plugins/aidrian/bin/aidrian');

// A command in the test's process (test/cli-call.mjs), and one as a process: runProcess is kept where only a process shows
// the behaviour, docs/test-processes.md#commands-in-the-tests-process, and each one says why.
const run = (args, cwd = EXAMPLE, env = process.env) => cliCall(args, { cwd, env });
const runProcess = (args, cwd = EXAMPLE, env = process.env) => spawnSync(CLI, args, { cwd, encoding: 'utf8', env });

test('check prints ok in the example consumer, from a subfolder, and with --project', async () => {
  // A case marked 'process' runs as one, so bin/aidrian's own entry, the exit code it sets, and what it writes stay tested.
  const cases = [[['check'], EXAMPLE, 'process'], [['check'], path.join(EXAMPLE, 'src')], [['check', '--project', EXAMPLE], ROOT]];
  for (const [args, cwd, how] of cases) {
    const { status, stdout, stderr } = how === 'process' ? runProcess(args, cwd) : await run(args, cwd);
    assert.deepEqual([status, stderr], [0, ''], args.join(' '));
    assert.match(stdout, /^ok: \.aidrian \(2 buckets, 8 docs\)\nstate: \/\S+\nbudget: \d+ of 16384 always-doc bytes \(engineering \d+, product 0\)\nsummaries: longest \d+ of 160 characters \("\S+\.md", \d+ characters left\)\nreadiness: specialists claude \d+, codex \d+, opencode \d+; skills \d+; model pins 0 of 0\n$/, args.join(' '));
  }
});

test('check fails with every error, and names the folder it started from when there is no project', async (t) => {
  // realpath: on macOS the temp folder is behind a symlink, and the command prints the real path.
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-cli-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const none = await run(['check'], dir);
  assert.equal(none.status, 1);
  assert.equal(none.stderr, `no project folder at or above ${dir}; run aidrian init\n`);

  mkdirSync(path.join(dir, '.aidrian'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, extra: 1, pr: { reviewer: 'x' }, github: { maxReviewRounds: 'ten' }, telemetry: { max_mb: 5 } }));
  writeFileSync(path.join(dir, '.gitignore'), '.aidrian.local.json\n.worktrees/\n');
  const bad = await run(['check'], dir);
  assert.equal(bad.status, 1);
  assert.equal(bad.stdout, '');
  assert.equal(
    bad.stderr,
    '.aidrian/config.json: unknown key "extra"\n.aidrian/config.json: "pr" is now "github": rename the key\n' +
      '.aidrian/config.json: "github.maxReviewRounds" must be a whole number above 0\n' +
      '.aidrian/config.json: "telemetry.max_mb" is now "telemetry.maxMb": rename the key\n',
  );
});

// The local file is per machine and git-ignored: written once for the newest plugin, it must not fail an older one's
// check, or a pre-commit hook that runs it refuses every commit there.
test('check passes a local file with keys from a newer release, warns on each, and a known key with a bad value still fails', async (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-cli-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, '.aidrian'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1 }));
  writeFileSync(path.join(dir, '.gitignore'), '.aidrian.local.json\n.worktrees/\n');
  const local = path.join(dir, '.aidrian.local.json');
  const future = {
    nextRelease: { background: 'on' },
    names: { human: 'the lead', nickname: 'x' },
    github: { unattendedWaiver: 'off', nextSwitch: { enabled: true } },
    review: { nextKey: 1 },
    decisions: { nextKey: 1 },
    telemetry: { nextKey: 1 },
  };
  writeFileSync(local, JSON.stringify(future));
  const ok = await run(['check'], dir);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /^ok: /u);
  const warned = ok.stderr.split('\n').filter((line) => line.includes('.aidrian.local.json'));
  assert.deepEqual(warned, [
    'warning: .aidrian.local.json: unknown key "nextRelease"',
    'warning: .aidrian.local.json: unknown key "github.nextSwitch"; only "github.autoMerge" and "github.unattendedWaiver" are machine settings',
    'warning: .aidrian.local.json: unknown key "names.nickname"',
    'warning: .aidrian.local.json: unknown key "telemetry.nextKey"',
    'warning: .aidrian.local.json: unknown key "review.nextKey"; only "review.engine", "review.visual", "review.productFeedback.auto", and "review.publish" are machine settings',
    'warning: .aidrian.local.json: unknown key "decisions.nextKey"',
  ]);
  const project = findProject(dir);
  assert.equal(loadConfig(project).config.names.human, 'the lead', 'the rest of the file applies');
  assert.equal(project.localUnattendedWaiver, 'off', 'a switch it sets holds');

  // A known key with a bad value stays an error, and so does an unknown key in an agent's gates, which would lift a gate.
  for (const [extra, error] of [
    [{ names: { human: 3 } }, '.aidrian.local.json: "names.human" must be a non-empty string'],
    [{ agents: { explorer: { block: ['Bash'] } } }, '.aidrian.local.json: unknown key "agents.explorer.block"'],
  ]) {
    writeFileSync(local, JSON.stringify({ nextRelease: 1, ...extra }));
    const bad = await run(['check'], dir);
    assert.equal(bad.status, 1, JSON.stringify(extra));
    assert.ok(bad.stderr.split('\n').includes(error), bad.stderr);
    assert.ok(bad.stderr.split('\n').includes('warning: .aidrian.local.json: unknown key "nextRelease"'), bad.stderr);
  }
});

test('in a worktree made before the project folder was committed, both commands say so instead of asking for init', async (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-cli-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => spawnSync('git', ['-C', dir, '-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
  git('init', '-q', '-b', 'trunk');
  writeFileSync(path.join(dir, '.gitignore'), '.worktrees/\n');
  git('add', '.');
  git('commit', '-q', '-m', 'init');
  const tree = path.join(dir, '.worktrees/old');
  git('worktree', 'add', '-q', '-b', 'old', tree);
  mkdirSync(path.join(dir, '.aidrian'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, git: { defaultBranch: 'trunk' } }));
  mkdirSync(path.join(tree, 'src'));

  const expected = (from) => `no project folder at or above ${from}: this worktree was created before .aidrian/ was committed and pushed; recreate it or merge trunk\n`;
  for (const from of [tree, path.join(tree, 'src')]) {
    assert.deepEqual([(await run(['check'], from)).status, (await run(['check'], from)).stderr], [1, expected(from)], from);
  }
  const knowledge = spawnSync(path.join(ROOT, 'plugins/aidrian/bin/aidrian-knowledge'), ['tags'], { cwd: tree, encoding: 'utf8' });
  assert.deepEqual([knowledge.status, knowledge.stderr], [1, expected(tree)]);
  assert.doesNotMatch((await run(['check'], dir)).stderr, /no project folder/, 'the main checkout has the project');
});

test('--help, -h, and help print the usage on stdout and exit 0, for both commands', async () => {
  // A flag marked 'process' runs as one, so bin/aidrian's own entry prints the usage and exits 0.
  for (const [flag, how] of [['--help', 'process'], ['-h'], ['help']]) {
    const { status, stdout, stderr } = how === 'process' ? runProcess([flag]) : await run([flag]);
    assert.deepEqual([status, stderr], [0, ''], flag);
    assert.match(stdout, /^usage: aidrian <command> \[args\]\n\n {2}aidrian check \[--project DIR\]\n/, flag);
    assert.doesNotMatch(stdout, /unknown command/);
    const knowledge = spawnSync(path.join(ROOT, 'plugins/aidrian/bin/aidrian-knowledge'), [flag], { cwd: EXAMPLE, encoding: 'utf8' });
    assert.deepEqual([knowledge.status, knowledge.stderr], [0, ''], flag);
    assert.match(knowledge.stdout, /^usage: aidrian-knowledge <command> \[--project DIR\] \[args\]\n/, flag);
  }
});

test('the usage fits 100 columns, with one line for each form of a command and its wrapped parts indented under it', async () => {
  const { stdout } = await run(['--help']);
  const lines = stdout.trimEnd().split('\n');
  assert.deepEqual(lines.filter((line) => line.length > 100), []);
  assert.deepEqual(lines.filter((line) => line.startsWith('  aidrian lesson ')).map((line) => line.split(' ')[4]), ['add', 'list', 'resolve', 'update', 'stats', 'nudge', 'migrate']);
  assert.deepEqual(lines.filter((line) => line.startsWith('  aidrian worktree ')).map((line) => line.split(' ')[4]), ['new', 'cleanup']);
  assert.ok(lines.some((line) => line.startsWith('  aidrian session snapshot [--session ID] [--transcript PATH]')), 'the usage lists session snapshot');
  assert.ok(lines.includes('  aidrian sessions idle [--json]'), 'the usage lists sessions idle');
  for (const args of [['sessions'], ['sessions', 'idle', '--bogus']]) {
    const wrong = await run(args);
    assert.equal(wrong.status, 1, args.join(' '));
    assert.match(wrong.stderr, /aidrian sessions idle \[--json\]/u, args.join(' '));
  }
  assert.ok(lines.includes('  aidrian commit-msg (--file PATH | --message TEXT) [--project DIR]'), 'a choice in parentheses is one form');
  assert.ok(lines.includes('  aidrian pre-commit [--project DIR]'));
  const preflight = lines.indexOf('  aidrian push-preflight [--cwd DIR]');
  assert.notEqual(preflight, -1, 'the push preflight takes the folder the run will work in');
  assert.match(lines[preflight + 1], /^ {6}say whether the host would let a session push to the remote origin/u);
  assert.deepEqual(usageLines('push-preflight', ''), ['aidrian push-preflight'], 'a command that takes no argument is listed by its name alone');
  const lesson = lines.findIndex((line) => line.startsWith('  aidrian lesson add '));
  assert.match(lines[lesson + 1], /^ {10}\[/, 'a wrapped usage line sits deeper than the description');
  const misuse = await run(['worktree', 'bogus']);
  assert.deepEqual(misuse.stderr.split('\n').slice(0, 2), [
    'usage: aidrian worktree new BRANCH [--base REF] [--slug NAME] [--fetch] [--plan] [--reuse-existing]',
    '       aidrian worktree cleanup [plan|execute] [--only PATH] [--min-age 24h] [--force]',
  ]);
});

test('a missing or unknown command, an unknown option, or a stray argument prints the usage and exits 1', async () => {
  const cases = [
    [[], null],
    [['nope'], /\n\nunknown command: nope\n$/, 'process'],
    [['config', 'check'], /\n\nunknown command: config\n$/],
    [['check', '--bogus'], /\n\nUnknown option '--bogus'/, 'process'],
    [['check', '--project'], /\n\nOption '--project <value>' argument missing/],
    [['init', 'stray'], /\n\nUnexpected argument 'stray'/],
  ];
  // A case marked 'process', an unknown command and a bad option, runs as one, so bin/aidrian's own entry turns it into
  // exit 1 with the usage.
  for (const [args, expected, how] of cases) {
    const { status, stdout, stderr } = how === 'process' ? runProcess(args) : await run(args);
    assert.equal(status, 1, args.join(' '));
    assert.equal(stdout, '');
    assert.match(stderr, /^usage: aidrian <command> \[args\]\n\n {2}aidrian check \[--project DIR\]\n(?: {6}.*\n)+ {2}aidrian init \[--project DIR\]\n(?: {6}.*\n)+ {2}aidrian state \[--project DIR\] \[--id\]\n/);
    if (expected) assert.match(stderr, expected, args.join(' '));
  }
});

// Leave main unborn so fixtures can commit config and docs together.
function initDecisionsRepo(t) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-cli-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => {
    const out = spawnSync('git', ['-C', dir, '-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
    assert.equal(out.status, 0, out.stderr);
    return out.stdout.trim();
  };
  const write = (value) => writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, decisions: value }));
  git('init', '-q', '-b', 'main');
  mkdirSync(path.join(dir, '.aidrian'));
  return { dir, git, write };
}

function decisionsRepo(t, decisions) {
  const repo = initDecisionsRepo(t);
  repo.write(decisions);
  repo.git('add', '.');
  repo.git('commit', '-q', '-m', 'config');
  return repo;
}

const pick = ({ authority, rule, base }) => [authority, rule, base];

// An environment whose `git` runs `script` first, then the real git, unless the script exits.
const fake = (t, script) => {
  const real = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  const bin = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-git-')));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  writeFileSync(path.join(bin, 'git'), `#!/bin/sh\n${script}\nexec ${real} "$@"\n`);
  chmodSync(path.join(bin, 'git'), 0o755);
  return { ...process.env, PATH: `${bin}:${process.env.PATH}` };
};

const resolveCopy = async (dir, ...more) => {
  const { status, stdout, stderr } = await run(['decisions', 'resolve', '--domain', 'ux', '--class', 'copy', '--reversible', 'no,no,no,no', ...more], dir);
  assert.deepEqual([status, stderr], [0, '']);
  return JSON.parse(stdout);
};

test('decisions resolve says ask with the matched rule, for a floor class, an unknown class, and any yes or missing answer', async (t) => {
  const { dir } = decisionsRepo(t, { maxMode: 'decide-reversible', mode: 'decide-reversible' });
  const env = logEnv(t);
  const resolve = async (...args) => {
    const { status, stdout, stderr } = await run(['decisions', 'resolve', ...args], dir, env);
    assert.deepEqual([status, stderr], [0, ''], args.join(' '));
    return JSON.parse(stdout);
  };
  const copy = await resolve('--domain', 'ux', '--class', 'copy', '--reversible', 'no,no,no,no');
  assert.deepEqual(pick(copy).slice(0, 2), ['decide', 'mode']);
  assert.equal((await resolve('--domain', 'ux', '--class', 'money', '--reversible', 'no,no,no,no')).rule, 'floor-class');
  assert.equal((await resolve('--domain', 'ux', '--class', 'pricing', '--reversible', 'no,no,no,no')).rule, 'unknown-class');
  for (const answers of ['yes,no,no,no', 'no,no,no,yes', 'no,no,no', 'no']) {
    const answer = await resolve('--domain', 'ux', '--class', 'copy', '--reversible', answers);
    assert.deepEqual(pick(answer).slice(0, 2), ['ask', 'reversibility'], answers);
  }
  assert.equal((await resolve('--domain', 'ux', '--class', 'copy')).rule, 'reversibility', 'no answers at all');
  assert.deepEqual((await decisionRows(dir, env)).map(({ rule }) => rule), [
    'mode', 'floor-class', 'unknown-class',
    'reversibility', 'reversibility', 'reversibility', 'reversibility', 'reversibility',
  ]);
});

test('decisions resolve judges product-behaviour under the product domain, whoever raises it', async (t) => {
  const resolve = async (dir, domain, kind) => JSON.parse((await run(['decisions', 'resolve', '--domain', domain, '--class', kind, '--reversible', 'no,no,no,no'], dir)).stdout).authority;
  const held = decisionsRepo(t, { maxMode: 'decide-reversible', mode: 'ask', domains: { ux: 'decide-reversible', product: 'ask' } }).dir;
  assert.equal(await resolve(held, 'ux', 'product-behaviour'), 'ask', 'a ux owner cannot settle it where product asks');
  assert.equal(await resolve(held, 'ux', 'copy'), 'decide', 'another class still follows its owner');
  const open = decisionsRepo(t, { maxMode: 'decide-reversible', mode: 'ask', domains: { ux: 'ask', product: 'decide-reversible' } }).dir;
  assert.equal(await resolve(open, 'ux', 'product-behaviour'), 'decide', 'the product domain answers either way');
  const vocab = JSON.parse((await run(['decisions', 'resolve', '--vocab'], held)).stdout);
  assert.equal(vocab.classes['product-behaviour'].domain, 'product', 'the vocabulary says so, for the deciding agent and its marker');
  assert.equal(vocab.classes.copy.domain, undefined);
});

test('decisions resolve prints the base branch\'s secondLook, so a working-copy edit cannot change it', async (t) => {
  const look = { agent: 'critic', minSeverity: 'low' };
  const { dir, git, write } = decisionsRepo(t, { secondLook: look });
  assert.deepEqual((await resolveCopy(dir)).secondLook, look, 'the committed block');
  git('switch', '-q', '-c', 'feature');
  write({ secondLook: null });
  assert.deepEqual((await resolveCopy(dir)).secondLook, look, 'an uncommitted edit');
  git('commit', '-q', '-am', 'turn it off');
  assert.deepEqual((await resolveCopy(dir)).secondLook, look, 'a commit on the branch');
  git('switch', '-q', 'main');
  git('merge', '-q', '--ff-only', 'feature');
  assert.equal((await resolveCopy(dir)).secondLook, null, 'once the base branch has it');
});

test('decisions resolve reads the base branch, so a branch cannot raise its own authority', async (t) => {
  const { dir, git, write } = decisionsRepo(t, { mode: 'ask' });
  const main = git('rev-parse', 'main');
  git('switch', '-q', '-c', 'feature');
  write({ maxMode: 'decide-reversible', mode: 'decide-reversible' });
  const edited = await resolveCopy(dir);
  assert.deepEqual([edited.authority, edited.base], ['ask', main], 'an uncommitted edit');
  git('commit', '-q', '-am', 'raise');
  const committed = await resolveCopy(dir);
  assert.deepEqual([committed.authority, committed.base], ['ask', main], 'a commit on the branch');

  git('switch', '-q', 'main');
  git('merge', '-q', '--ff-only', 'feature');
  git('switch', '-q', 'feature');
  assert.equal((await resolveCopy(dir)).authority, 'decide', 'once the base branch has it');
});

test('decisions resolve prefers origin/HEAD, which the working copy cannot move, over the default branch config.json names', async (t) => {
  const { dir, git } = decisionsRepo(t, { mode: 'ask' });
  const main = git('rev-parse', 'main');
  git('update-ref', 'refs/remotes/origin/main', main);
  git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  git('switch', '-q', '-c', 'feature');
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, git: { defaultBranch: 'feature' }, decisions: { maxMode: 'decide-reversible', mode: 'decide-reversible' } }));
  git('commit', '-q', '-am', 'point the default branch at this one');
  const { authority, base } = await resolveCopy(dir);
  assert.deepEqual([authority, base], ['ask', main]);
});

test('decisions resolve holds the local file to the base branch ceiling, and an out-of-git project reads its working copy', async (t) => {
  const { dir, git, write } = decisionsRepo(t, { mode: 'ask', maxMode: 'ask' });
  writeFileSync(path.join(dir, '.gitignore'), '.aidrian.local.json\n');
  writeFileSync(path.join(dir, '.aidrian.local.json'), JSON.stringify({ decisions: { mode: 'decide-reversible' } }));
  git('switch', '-q', '-c', 'feature');
  assert.equal((await resolveCopy(dir)).authority, 'ask', 'the base maxMode holds the local mode down');
  write({ mode: 'ask', maxMode: 'decide-reversible' });
  assert.equal((await resolveCopy(dir)).authority, 'ask', 'a working-copy maxMode does not lift the ceiling');
  git('switch', '-q', '-f', 'main');
  write({ mode: 'ask', maxMode: 'decide-reversible' });
  git('commit', '-q', '-am', 'allow');
  assert.equal((await resolveCopy(dir)).authority, 'decide', 'the base allows it, and the local file sets it');

  const plain = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-cli-')));
  t.after(() => rmSync(plain, { recursive: true, force: true }));
  mkdirSync(path.join(plain, '.aidrian'));
  writeFileSync(path.join(plain, '.aidrian/config.json'), JSON.stringify({ version: 1, decisions: { maxMode: 'decide-reversible', mode: 'decide-reversible' } }));
  const { authority, base } = await resolveCopy(plain);
  assert.deepEqual([authority, base], ['decide', null]);
});

test('decisions resolve never takes its base from a branch that names itself in git.defaultBranch', async (t) => {
  const repoAt = (origin) => {
    const repo = decisionsRepo(t, { mode: 'ask' });
    const main = repo.git('rev-parse', 'main');
    if (origin) repo.git('update-ref', 'refs/remotes/origin/main', main);
    repo.git('switch', '-q', '-c', 'feature');
    writeFileSync(path.join(repo.dir, '.aidrian/config.json'), JSON.stringify({ version: 1, git: { defaultBranch: 'feature' }, decisions: { maxMode: 'decide-reversible', mode: 'decide-reversible' } }));
    repo.git('commit', '-q', '-am', 'name this branch the default');
    repo.git('update-ref', 'refs/remotes/origin/feature', 'HEAD');
    return { ...repo, main };
  };
  const withOrigin = repoAt(true);
  const remote = await resolveCopy(withOrigin.dir);
  assert.deepEqual([remote.authority, remote.base], ['ask', withOrigin.main], 'origin/main, with no origin/HEAD');
  const without = repoAt(false);
  const local = await resolveCopy(without.dir);
  assert.deepEqual([local.authority, local.base], ['ask', without.main], 'the local main, with no origin/main');
  without.git('branch', '-q', '-D', 'main');
  assert.deepEqual(pick(await resolveCopy(without.dir)), ['ask', 'no-base', null], 'no main at all: nothing the working copy names is a base');
});

test('decisions resolve falls back to origin/main, ahead of a local main, with no origin/HEAD', async (t) => {
  const { dir, git, write } = decisionsRepo(t, { maxMode: 'decide-reversible', mode: 'decide-reversible' });
  const pushed = git('rev-parse', 'main');
  git('update-ref', 'refs/remotes/origin/main', pushed);
  write({ mode: 'ask' });
  git('commit', '-q', '-am', 'a local main the remote does not have');
  git('switch', '-q', '-c', 'feature');
  const withLocal = await resolveCopy(dir);
  assert.deepEqual([withLocal.authority, withLocal.base], ['decide', pushed]);
  git('branch', '-q', '-D', 'main');
  const withoutLocal = await resolveCopy(dir);
  assert.deepEqual([withoutLocal.authority, withoutLocal.base], ['decide', pushed], 'with no local main at all');
});

test('decisions resolve takes a local main only with no remote at all: a remote of another name gives no-base', async (t) => {
  const { dir, git } = decisionsRepo(t, { maxMode: 'decide-reversible', mode: 'decide-reversible' });
  const main = git('rev-parse', 'main');
  assert.deepEqual(pick(await resolveCopy(dir)), ['decide', 'mode', main], 'no remote: the local main is the only record of the base');
  git('remote', 'add', 'upstream', 'https://example.com/upstream.git');
  git('update-ref', 'refs/remotes/upstream/main', main);
  assert.deepEqual(pick(await resolveCopy(dir)), ['ask', 'no-base', null], 'only upstream: its main is not a name this command reads, and the local main does not stand in');
  git('remote', 'add', 'origin', 'https://example.com/origin.git');
  assert.deepEqual(pick(await resolveCopy(dir)), ['ask', 'no-base', null], 'an origin with no fetched refs names no base yet');
  git('update-ref', 'refs/remotes/origin/main', main);
  assert.deepEqual(pick(await resolveCopy(dir)), ['decide', 'mode', main], 'origin added and fetched, one remedy config.md names');

  const renamed = decisionsRepo(t, { maxMode: 'decide-reversible', mode: 'decide-reversible' });
  renamed.git('remote', 'add', 'upstream', 'https://example.com/upstream.git');
  renamed.git('update-ref', 'refs/remotes/upstream/main', 'main');
  assert.equal((await resolveCopy(renamed.dir)).rule, 'no-base');
  renamed.git('remote', 'rename', 'upstream', 'origin');
  assert.equal((await resolveCopy(renamed.dir)).authority, 'decide', 'upstream renamed to origin, the other remedy config.md names');
});

test('inside git with no base, or a git that fails or stalls, resolve asks and never reads the working copy', async (t) => {
  const { dir, git, write } = decisionsRepo(t, { maxMode: 'decide-reversible', mode: 'decide-reversible' });
  git('branch', '-q', '-m', 'main', 'trunk');
  write({ maxMode: 'decide-reversible', mode: 'decide-reversible' });
  assert.deepEqual(pick(await resolveCopy(dir)), ['ask', 'no-base', null], 'no base branch');

  git('branch', '-q', '-m', 'trunk', 'main');
  assert.equal((await resolveCopy(dir)).authority, 'decide', 'the base is back');
  const resolved = async (env) => {
    const { status, stdout, stderr } = await run(['decisions', 'resolve', '--domain', 'ux', '--class', 'copy', '--reversible', 'no,no,no,no'], dir, env);
    assert.deepEqual([status, stderr], [0, '']);
    return JSON.parse(stdout);
  };
  assert.deepEqual(pick(await resolved(fake(t, 'exit 3'))), ['ask', 'no-base', null], 'git fails on everything');
  assert.deepEqual(pick(await resolved(fake(t, 'case " $* " in *" --verify "*) exit 3;; esac'))), ['ask', 'no-base', null], 'git fails on the base ref');
  assert.deepEqual(pick(await resolved(fake(t, 'case " $* " in *" --verify "*) exec sleep 30;; esac'))), ['ask', 'no-base', null], 'git stalls on the base ref');
  assert.deepEqual(pick(await resolved(fake(t, 'case " $* " in *" remote "*) exit 3;; esac'))), ['ask', 'no-base', null], 'git fails listing the remotes: the local main does not stand in');
  const failedShow = await resolved(fake(t, 'case " $* " in *" show "*) exit 3;; esac'));
  assert.deepEqual([failedShow.authority, failedShow.rule], ['ask', 'no-base'], 'git fails reading the base config');
});

test('decisions resolve takes the config folder from the base commit, and a base with no team block holds every decision at ask', async (t) => {
  const raise = (dir) => writeFileSync(path.join(dir, '.aidrian.local.json'), JSON.stringify({ decisions: { mode: 'decide-reversible' } }));
  const route = decisionsRepo(t, { mode: 'ask', maxMode: 'ask' });
  raise(route.dir);
  // The base holds a raising config in a folder no one reads, so reading it would decide.
  mkdirSync(path.join(route.dir, 'other'));
  writeFileSync(path.join(route.dir, 'other/config.json'), JSON.stringify({ version: 1, decisions: { maxMode: 'decide-reversible', mode: 'decide-reversible' } }));
  route.git('add', 'other');
  route.git('commit', '-q', '-m', 'a folder the project does not name');
  route.git('switch', '-q', '-c', 'feature');
  writeFileSync(path.join(route.dir, '.aidrian.json'), JSON.stringify({ dir: 'other' }));
  assert.equal((await resolveCopy(route.dir)).authority, 'ask', 'an uncommitted {"dir":"other"} does not move the lookup off the team maxMode');
  route.git('add', '.aidrian.json');
  route.git('commit', '-q', '-m', 'move the folder on the branch');
  assert.equal((await resolveCopy(route.dir)).authority, 'ask', 'nor does the same move committed on the branch');

  const moved = decisionsRepo(t, {});
  mkdirSync(path.join(moved.dir, 'team'));
  writeFileSync(path.join(moved.dir, 'team/config.json'), JSON.stringify({ version: 1, decisions: { maxMode: 'decide-reversible', mode: 'decide-reversible' } }));
  writeFileSync(path.join(moved.dir, '.aidrian.json'), JSON.stringify({ dir: 'team' }));
  moved.git('add', '.');
  moved.git('commit', '-q', '-m', 'the team moved its folder');
  moved.git('switch', '-q', '-c', 'feature');
  assert.equal((await resolveCopy(moved.dir)).authority, 'decide', 'the folder the base names is read');

  const atBase = async (text, override) => {
    const repo = initDecisionsRepo(t);
    writeFileSync(path.join(repo.dir, '.aidrian/config.json'), text);
    if (override !== undefined) writeFileSync(path.join(repo.dir, '.aidrian.json'), override);
    repo.git('add', '.');
    repo.git('commit', '-q', '-m', 'the base');
    repo.git('switch', '-q', '-c', 'feature');
    rmSync(path.join(repo.dir, '.aidrian.json'), { force: true });
    repo.write({ maxMode: 'decide-reversible', mode: 'decide-reversible' });
    raise(repo.dir);
    return (await resolveCopy(repo.dir)).authority;
  };
  assert.equal(await atBase('{ not json'), 'ask', 'a base config that does not parse');
  assert.equal(await atBase(JSON.stringify({ version: 99, decisions: { maxMode: 'decide-reversible', mode: 'decide-reversible' } })), 'ask', 'a base config of another version');
  const optedIn = JSON.stringify({ version: 1, decisions: { maxMode: 'decide-reversible' } });
  assert.equal(await atBase(optedIn, '{ not json'), 'ask', 'a base .aidrian.json that does not parse');
  assert.equal(await atBase(optedIn, JSON.stringify({ dir: '../up' })), 'ask', 'a base .aidrian.json that names no usable folder');
  assert.equal(await atBase(optedIn, JSON.stringify({ dir: 'nowhere' })), 'ask', 'a base .aidrian.json whose folder has no config');
  assert.equal(await atBase(JSON.stringify({ version: 1 })), 'ask', 'a valid base with no decisions key has not opted in, so the local file raises nothing');
  assert.equal(await atBase(optedIn), 'decide', 'a committed ceiling honours the local raise');

  const empty = decisionsRepo(t, {});
  empty.git('rm', '-q', '-r', '--cached', '.aidrian');
  empty.git('commit', '-q', '--allow-empty', '-m', 'no config at the base');
  empty.git('switch', '-q', '-c', 'feature');
  raise(empty.dir);
  assert.equal((await resolveCopy(empty.dir)).authority, 'ask', 'a base with no config.json');
});

test('decisions resolve reads the local file from the main checkout in a linked worktree, held to the base ceiling', async (t) => {
  const open = decisionsRepo(t, { maxMode: 'decide-reversible' });
  writeFileSync(path.join(open.dir, '.aidrian.local.json'), JSON.stringify({ decisions: { mode: 'decide-reversible' } }));
  const tree = path.join(open.dir, '.worktrees/wt');
  open.git('worktree', 'add', '-q', '-b', 'wt', tree);
  assert.equal((await resolveCopy(open.dir)).authority, 'decide', 'in the main checkout');
  assert.equal((await resolveCopy(tree)).authority, 'decide', 'the worktree has no copy of the file, and reads the main checkout\'s');

  const capped = decisionsRepo(t, { maxMode: 'ask' });
  writeFileSync(path.join(capped.dir, '.aidrian.local.json'), JSON.stringify({ decisions: { mode: 'decide-reversible' } }));
  const held = path.join(capped.dir, '.worktrees/wt');
  capped.git('worktree', 'add', '-q', '-b', 'wt', held);
  assert.equal((await resolveCopy(held)).authority, 'ask');

  const only = decisionsRepo(t, { maxMode: 'decide-reversible' });
  const own = path.join(only.dir, '.worktrees/wt');
  only.git('worktree', 'add', '-q', '-b', 'wt', own);
  writeFileSync(path.join(own, '.aidrian.local.json'), JSON.stringify({ decisions: { mode: 'decide-reversible' } }));
  assert.equal((await resolveCopy(own)).authority, 'ask', 'a file only in the worktree raises nothing');
  writeFileSync(path.join(only.dir, '.aidrian.local.json'), JSON.stringify({ decisions: { domains: { ux: 'ask' } } }));
  assert.equal((await resolveCopy(own)).authority, 'ask', 'with both, the main checkout\'s decisions apply, not the worktree\'s');
  writeFileSync(path.join(only.dir, '.aidrian.local.json'), JSON.stringify({ decisions: { mode: 'decide-reversible' } }));
  rmSync(path.join(own, '.aidrian.local.json'));
  assert.equal((await resolveCopy(own)).authority, 'decide', 'the main checkout\'s file still applies in the worktree');
});

test('decisions resolve treats every spelling of a --doc as the same path from the project root', async (t) => {
  const { dir, git } = decisionsRepo(t, { maxMode: 'decide-reversible', mode: 'decide-reversible', escalateDocs: ['docs/pricing.md', 'docs/terms.md#refunds'] });
  mkdirSync(path.join(dir, 'src'));
  mkdirSync(path.join(dir, 'docs'));
  writeFileSync(path.join(dir, 'docs/pricing.md'), '# Pricing\n');
  const outside = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-cli-')));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  git('switch', '-q', '-c', 'feature');
  const rule = async (cwd, ...docs) => {
    const out = await resolveCopy(cwd, ...docs.flatMap((doc) => ['--doc', doc]));
    return [out.authority, out.rule];
  };
  const src = path.join(dir, 'src');
  const asked = ['ask', 'escalate-doc'];
  assert.deepEqual(await rule(dir, 'docs/pricing.md'), asked);
  assert.deepEqual(await rule(dir, './docs/pricing.md'), asked, './');
  assert.deepEqual(await rule(dir, path.join(dir, 'docs/pricing.md')), asked, 'absolute');
  assert.deepEqual(await rule(src, '../docs/pricing.md'), asked, '../ from a subfolder');
  assert.deepEqual(await rule(dir, 'docs//pricing.md'), asked, '//');
  assert.deepEqual(await rule(dir, 'docs/./pricing.md'), asked, '/./');
  assert.deepEqual(await rule(dir, 'docs/x/../pricing.md'), asked, 'x/../');
  assert.deepEqual(await rule(dir, `${dir}/docs/terms.md#refunds`), asked, 'absolute, keeping its section');
  assert.deepEqual(await rule(dir, 'docs/terms.md'), asked, 'no section names the listed one too');
  assert.deepEqual(await rule(dir, 'docs/terms.md#other'), ['decide', 'mode'], 'another section');
  assert.deepEqual(await rule(dir, 'docs/guide.md'), ['decide', 'mode'], 'another doc');
  const away = ['ask', 'doc-outside-project'];
  assert.deepEqual(await rule(dir, '../elsewhere.md'), away, '../ out of the project');
  assert.deepEqual(await rule(dir, path.join(outside, 'a.md')), away, 'an absolute path elsewhere');
  assert.deepEqual(await rule(src, '../../elsewhere.md#x'), away, '../../ from a subfolder, with a section');
  assert.deepEqual((await rule(outside, 'docs/pricing.md')).slice(0, 1), ['ask'], 'run from elsewhere with no project, no rule covers it');
});

test('a bad decisions value at the base holds every decision at ask, on a clean branch, though the local file raises the mode', async (t) => {
  const cases = [
    ['maxMode', { mode: 'decide-reversible', maxMode: 'bogus' }],
    ['mode', { maxMode: 'decide-reversible', mode: 'bogus' }],
    ['escalate', { maxMode: 'decide-reversible', mode: 'decide-reversible', escalate: ['pricing'] }],
    ['escalateDocs', { maxMode: 'decide-reversible', mode: 'decide-reversible', escalateDocs: ['docs/*.md'] }],
    ['an unknown key', { maxMode: 'decide-reversible', mode: 'decide-reversible', other: 1 }],
    ['a block that is no object', 'decide-reversible'],
  ];
  for (const [name, decisions] of cases) {
    const { dir, git, write } = decisionsRepo(t, decisions);
    git('switch', '-q', '-c', 'feature');
    write({ maxMode: 'decide-reversible', mode: 'decide-reversible' });
    git('commit', '-q', '-am', 'a clean working copy');
    writeFileSync(path.join(dir, '.aidrian.local.json'), JSON.stringify({ decisions: { mode: 'decide-reversible' } }));
    assert.equal((await resolveCopy(dir)).authority, 'ask', name);
  }
  const { dir, git, write } = decisionsRepo(t, { maxMode: 'decide-reversible', mode: 'decide-reversible' });
  git('switch', '-q', '-c', 'feature');
  write({ maxMode: 'decide-reversible', mode: 'decide-reversible' });
  assert.equal((await resolveCopy(dir)).authority, 'decide', 'a clean base still decides');
  const elsewhere = decisionsRepo(t, { maxMode: 'decide-reversible', mode: 'decide-reversible' });
  writeFileSync(path.join(elsewhere.dir, '.aidrian/config.json'), JSON.stringify({ version: 1, decisions: { maxMode: 'decide-reversible', mode: 'decide-reversible' }, github: { maxReviewRounds: 'ten' } }));
  elsewhere.git('commit', '-q', '-am', 'a bad value in another group');
  elsewhere.git('switch', '-q', '-c', 'feature');
  writeFileSync(path.join(elsewhere.dir, '.aidrian/config.json'), JSON.stringify({ version: 1 }));
  assert.equal((await resolveCopy(elsewhere.dir)).authority, 'decide', 'an error outside decisions leaves the block as written');
});

test('decisions resolve reads a relative --doc from the current folder and from the project root', async (t) => {
  const { dir } = decisionsRepo(t, { maxMode: 'decide-reversible', mode: 'decide-reversible', escalateDocs: ['docs/pricing.md', 'src/notes.md'] });
  mkdirSync(path.join(dir, 'src'));
  const src = path.join(dir, 'src');
  const rule = async (cwd, doc) => {
    const out = await resolveCopy(cwd, '--doc', doc);
    return [out.authority, out.rule];
  };
  assert.deepEqual(await rule(src, 'docs/pricing.md'), ['ask', 'escalate-doc'], 'the root reading matches, from below the root');
  assert.deepEqual(await rule(src, 'notes.md'), ['ask', 'escalate-doc'], 'the current-folder reading matches');
  assert.deepEqual(await rule(src, 'docs/guide.md'), ['decide', 'mode'], 'neither reading matches');
  assert.deepEqual(await rule(src, '../docs/pricing.md'), ['ask', 'escalate-doc'], 'a path that climbs has its current-folder reading');
  assert.deepEqual(await rule(src, '../docs/guide.md'), ['decide', 'mode'], 'and no root reading, which would leave the project');
  assert.deepEqual(await rule(src, 'x/../docs/pricing.md'), ['ask', 'escalate-doc'], 'the root reading of a spelled path');
});

test('decisions resolve matches a symlinked escalateDocs file or folder, named by the link or by its target, in the entry or the --doc', async (t) => {
  const outside = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-cli-')));
  t.after(() => rmSync(outside, { recursive: true, force: true }));
  writeFileSync(path.join(outside, 'away.md'), '# Away\n');
  const asked = ['ask', 'escalate-doc'];
  const decide = ['decide', 'mode'];
  const repoWith = (escalateDocs) => {
    const { dir, git, write } = initDecisionsRepo(t);
    write({ maxMode: 'decide-reversible', mode: 'decide-reversible', escalateDocs });
    mkdirSync(path.join(dir, 'docs/real-legal'), { recursive: true });
    for (const file of ['target.md', 'guide.md', 'real-legal/a.md']) writeFileSync(path.join(dir, 'docs', file), '# Doc\n');
    symlinkSync('target.md', path.join(dir, 'docs/link.md'));
    symlinkSync('real-legal', path.join(dir, 'docs/legal'));
    symlinkSync(path.join(outside, 'away.md'), path.join(dir, 'docs/away.md'));
    git('add', '.aidrian', 'docs');
    git('commit', '-q', '-m', 'docs');
    return dir;
  };
  const rule = async (dir, doc) => {
    const out = await resolveCopy(dir, '--doc', doc);
    return [out.authority, out.rule];
  };

  const byLink = repoWith(['docs/link.md', 'docs/legal/']);
  assert.deepEqual(await rule(byLink, 'docs/link.md'), asked, 'file: entry and doc name the link');
  assert.deepEqual(await rule(byLink, 'docs/target.md'), asked, 'file: the entry names the link, the doc its target');
  assert.deepEqual(await rule(byLink, 'docs/legal/a.md'), asked, 'folder: entry and doc name the link');
  assert.deepEqual(await rule(byLink, 'docs/real-legal/a.md'), asked, 'folder: the entry names the link, the doc its target');
  assert.deepEqual(await rule(byLink, 'docs/guide.md'), decide, 'a doc neither reaches');

  const byTarget = repoWith(['docs/target.md', 'docs/real-legal/']);
  assert.deepEqual(await rule(byTarget, 'docs/link.md'), asked, 'file: the entry names the target, the doc the link');
  assert.deepEqual(await rule(byTarget, 'docs/target.md'), asked, 'file: entry and doc name the target');
  assert.deepEqual(await rule(byTarget, 'docs/legal/a.md'), asked, 'folder: the entry names the target, the doc the link');
  assert.deepEqual(await rule(byTarget, 'docs/real-legal/a.md'), asked, 'folder: entry and doc name the target');

  const section = repoWith(['docs/link.md#refunds']);
  assert.deepEqual(await rule(section, 'docs/target.md#refunds'), asked, 'a resolved entry keeps its section');
  assert.deepEqual(await rule(section, 'docs/link.md#refunds'), asked);
  assert.deepEqual(await rule(section, 'docs/target.md#other'), decide, 'another section of the target');
  assert.deepEqual(await rule(section, 'docs/link.md#other'), decide, 'another section of the link');

  assert.deepEqual(await rule(byLink, 'docs/away.md'), ['ask', 'doc-outside-project'], 'a link out of the project: its resolved reading decides, not the path as written');
  const alias = path.join(outside, 'alias');
  symlinkSync(byLink, alias);
  assert.deepEqual(await rule(byLink, path.join(alias, 'docs/link.md')), asked, 'an absolute path through a link to the project keeps the link inside it');
  assert.deepEqual(await rule(byLink, path.join(alias, 'docs/guide.md')), decide, 'and is not outside the project');

  const toRoot = repoWith(['docs/whole']);
  symlinkSync('..', path.join(toRoot, 'docs/whole'));
  assert.deepEqual(await rule(toRoot, 'docs/guide.md'), asked, 'an entry that links to the project root covers every doc');

  // A doc the entry covers, swapped in the working copy for a link to one it does not: the target alone would decide.
  const swap = (dir, file) => {
    rmSync(path.join(dir, file));
    symlinkSync('../guide.md', path.join(dir, file));
  };
  const real = decisionsRepo(t, { maxMode: 'decide-reversible', mode: 'decide-reversible', escalateDocs: ['docs/legal/'] });
  mkdirSync(path.join(real.dir, 'docs/legal'), { recursive: true });
  writeFileSync(path.join(real.dir, 'docs/guide.md'), '# Guide\n');
  writeFileSync(path.join(real.dir, 'docs/legal/a.md'), '# A\n');
  real.git('add', 'docs');
  real.git('commit', '-q', '-m', 'docs');
  swap(real.dir, 'docs/legal/a.md');
  assert.deepEqual(await rule(real.dir, 'docs/legal/a.md'), asked, 'swapped doc, by relative path: the path as written');
  const realAlias = path.join(outside, 'real-alias');
  symlinkSync(real.dir, realAlias);
  assert.deepEqual(await rule(real.dir, path.join(realAlias, 'docs/legal/a.md')), asked, 'swapped doc, by an absolute path through a link to the project: the root in any spelling');
  const linkedFolder = repoWith(['docs/legal/']);
  swap(linkedFolder, 'docs/real-legal/a.md');
  assert.deepEqual(await rule(linkedFolder, 'docs/legal/a.md'), asked, 'swapped doc in a folder that is itself a link: the entry as written');
});

test('decisions resolve compares a doc\'s path in any case, so another case of a listed doc asks on every disk', async (t) => {
  const { dir } = decisionsRepo(t, { maxMode: 'decide-reversible', mode: 'decide-reversible', escalateDocs: ['docs/pricing.md', 'docs/Later.md', 'docs/Legal/'] });
  mkdirSync(path.join(dir, 'docs'));
  writeFileSync(path.join(dir, 'docs/pricing.md'), '# Pricing\n');
  for (const doc of ['DOCS/PRICING.md', 'docs/Pricing.md#Plans', 'DOCS/new/../pricing.md']) {
    assert.equal((await resolveCopy(dir, '--doc', doc)).authority, 'ask', doc);
  }
  assert.equal((await resolveCopy(dir, '--doc', 'docs/pricing.md')).authority, 'ask');
  // No file on disk here, so no disk supplies a spelling: the comparison alone has to catch these.
  for (const doc of ['docs/later.md', 'docs/LATER.md', 'docs/legal/a.md', 'DOCS/LEGAL/b.md']) {
    assert.deepEqual(pick(await resolveCopy(dir, '--doc', doc)).slice(0, 2), ['ask', 'escalate-doc'], `${doc}: docs that differ only by case both ask`);
  }
  assert.equal((await resolveCopy(dir, '--doc', 'docs/not-yet.md')).authority, 'decide', 'a doc that does not exist yet still resolves');
});

test('in a clone, a local main never stands in for origin: no origin ref gives no-base', async (t) => {
  const source = decisionsRepo(t, { mode: 'ask' });
  const dest = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-cli-')));
  t.after(() => rmSync(dest, { recursive: true, force: true }));
  assert.equal(spawnSync('git', ['clone', '-q', source.dir, dest], { encoding: 'utf8' }).status, 0);
  const git = (...args) => {
    const out = spawnSync('git', ['-C', dest, '-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
    assert.equal(out.status, 0, out.stderr);
    return out.stdout.trim();
  };
  const pushed = git('rev-parse', 'origin/main');
  writeFileSync(path.join(dest, '.aidrian/config.json'), JSON.stringify({ version: 1, decisions: { maxMode: 'decide-reversible', mode: 'decide-reversible' } }));
  git('commit', '-q', '-am', 'a local main no one reviewed');
  const { authority, base } = await resolveCopy(dest);
  assert.deepEqual([authority, base], ['ask', pushed], 'origin/HEAD is the base');
  git('update-ref', '-d', 'refs/remotes/origin/main');
  git('symbolic-ref', '--delete', 'refs/remotes/origin/HEAD');
  const afterDeletion = await resolveCopy(dest);
  assert.deepEqual(pick(afterDeletion), ['ask', 'no-base', null], 'the local main does not stand in');
  assert.equal(afterDeletion.secondLook, null, 'no base, no second look');
});

test('decisions resolve --vocab lists the classes with definitions, and bad arguments exit 1 with the usage', async (t) => {
  const { dir } = decisionsRepo(t, {});
  // As a process, so the decisions command stays tested through bin/aidrian's own entry, as a session runs it.
  const vocab = JSON.parse(runProcess(['decisions', 'resolve', '--vocab'], dir).stdout);
  assert.deepEqual(Object.keys(vocab.classes).slice(0, 5), ['security', 'critical-flow', 'money', 'data-loss', 'unknown']);
  assert.equal(vocab.classes.money.floor, true);
  assert.equal(vocab.classes.copy.floor, false);
  assert.match(vocab.classes.copy.definition, /words/u);
  assert.deepEqual(Object.keys(vocab.reversibility), ['storedData', 'external', 'pricingOrContract', 'reachesUsersUnreviewed']);

  const bad = [
    [['decisions'], /decisions takes resolve, list, residuals, set, or undo/u],
    [['decisions', 'bogus'], /decisions takes resolve, list, residuals, set, or undo, not "bogus"/u],
    [['decisions', 'resolve', '--class', 'copy'], /resolve needs --domain and --class/u],
    [['decisions', 'resolve', '--domain', 'ux', '--class', 'copy', '--reversible', 'no,maybe'], /--reversible takes up to 4 answers/u],
    [['decisions', 'resolve', '--domain', 'ux', '--class', 'copy', '--reversible', 'no,no,no,no,no'], /--reversible takes up to 4 answers/u],
  ];
  for (const [args, expected] of bad) {
    const { status, stdout, stderr } = await run(args, dir);
    assert.deepEqual([status, stdout], [1, ''], args.join(' '));
    assert.match(stderr, /^usage: aidrian decisions resolve /u);
    assert.match(stderr, expected);
  }
});

// A project with one knowledge bucket, its docs from `docs` ({ name: text }), and no git.
function decisionDocs(t, docs) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-cli-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, '.aidrian/knowledge'), { recursive: true });
  mkdirSync(path.join(dir, 'docs'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1 }));
  const entries = Object.fromEntries(Object.keys(docs).map((name) => [name, { summary: `${name} rules`, tags: [] }]));
  writeFileSync(path.join(dir, '.aidrian/knowledge/10-docs.json'), JSON.stringify({ dir: 'docs', description: 'The rules.', docs: entries }));
  for (const [name, text] of Object.entries(docs)) writeFileSync(path.join(dir, 'docs', name), text);
  return dir;
}

const DECISION = '<!-- aidrian:decision id=refund-copy status=unconfirmed class=copy domain=ux date=2026-01-01 pr=41 -->';
const OLD_WORDING = '<!-- aidrian:decision-old id=refund-copy text="Refunds take ten days." -->';
const NEW_WORDING = '<!-- aidrian:decision-new id=refund-copy text="Rule." -->';
// A marker under the rule "Rule.", with the wording it wrote, for a test about anything else.
const decided = (id = 'refund-copy', marker = DECISION) => `${marker}\n${NEW_WORDING}`.replaceAll('refund-copy', id);
const listDecisions = async (dir) => {
  const { status, stdout, stderr } = await run(['decisions', 'list', '--json'], dir);
  assert.deepEqual([status, stderr], [0, '']);
  return JSON.parse(stdout);
};

test('decisions list prints each marker of the indexed docs, with its old wording, for a person and as JSON', async (t) => {
  const gap = DECISION.replaceAll('refund-copy', 'tab-order').replace('class=copy', 'class=ordering').replace('pr=41', 'pr=none').replace('unconfirmed', 'confirmed');
  const fiveDays = NEW_WORDING.replace('Rule.', 'Five days.');
  const tabs = NEW_WORDING.replace('refund-copy', 'tab-order').replace('Rule.', 'Tabs by use.');
  const dir = decisionDocs(t, { 'refunds.md': `# Refunds\n\nFive days.\n${DECISION}\n${OLD_WORDING}\n${fiveDays}\n`, 'ui.md': `Tabs by use.\n${gap}\n${tabs}\n`, 'plain.md': '# Nothing here\n' });
  writeFileSync(path.join(dir, 'docs/unindexed-sibling.txt'), `${DECISION}\n`);

  const out = await listDecisions(dir);
  assert.deepEqual(out.problems, []);
  assert.deepEqual(out.decisions.map(({ id, status, class: kind, domain, date, pr, doc, line, through, hasOldWording, oldWording, newWording }) => [id, status, kind, domain, date, pr, doc, line, through, hasOldWording, oldWording, newWording]), [
    ['refund-copy', 'unconfirmed', 'copy', 'ux', '2026-01-01', 41, 'docs/refunds.md', 4, 6, true, 'Refunds take ten days.', 'Five days.'],
    ['tab-order', 'confirmed', 'ordering', 'ux', '2026-01-01', null, 'docs/ui.md', 2, 3, false, null, 'Tabs by use.'],
  ]);
  assert.ok(out.decisions.every(({ ageDays }) => Number.isInteger(ageDays) && ageDays > 0));

  const { status, stdout, stderr } = await run(['decisions', 'list'], dir);
  assert.deepEqual([status, stderr], [0, '']);
  const rows = stdout.trimEnd().split('\n').map((row) => row.split('\t'));
  assert.deepEqual(rows.map(([id, state, kind, domain, , doc, pr, wording, wrote]) => [id, state, kind, domain, doc, pr, wording, wrote]), [
    ['refund-copy', 'unconfirmed', 'copy', 'ux', 'docs/refunds.md:4', 'pr=41', 'old wording: yes', 'new wording: yes'],
    ['tab-order', 'confirmed', 'ordering', 'ux', 'docs/ui.md:2', 'pr=none', 'old wording: no', 'new wording: yes'],
  ]);
  assert.match(rows[0][4], /^\d+d$/u);
  assert.equal((await run(['decisions', 'list', '--project', dir], ROOT)).stdout, stdout, '--project names the project');
});

test('decisions list reports a malformed marker, a broken old wording, and a repeated id, and still lists the rest', async (t) => {
  const dir = decisionDocs(t, {
    'a.md': `Rule.\n${DECISION.replace('class=copy', 'class=pricing')}\n\nRule.\n${DECISION.replaceAll('refund-copy', 'kept')}\n<!-- aidrian:decision-old id=kept text=oops -->\n${NEW_WORDING.replace('refund-copy', 'kept')}\n`,
    'b.md': `Rule.\n${decided('twice')}\n`,
    'c.md': `Rule.\n${decided('twice')}\n`,
  });
  const { decisions, problems } = await listDecisions(dir);
  assert.deepEqual(decisions.map(({ id, doc, hasOldWording, oldWording }) => [id, doc, hasOldWording, oldWording]), [
    ['kept', 'docs/a.md', true, null],
    ['twice', 'docs/b.md', false, null],
    ['twice', 'docs/c.md', false, null],
  ]);
  assert.deepEqual(problems.map(({ doc, line }) => [doc, line]), [['docs/a.md', 2], ['docs/a.md', 6], ['docs/b.md', 2], ['docs/c.md', 2]]);
  assert.match(problems[0].problem, /class "pricing"/u);
  assert.match(problems[1].problem, /text="/u);
  assert.match(problems[2].problem, /id "twice" is also at docs\/c\.md:2/u);
  assert.match(problems[3].problem, /id "twice" is also at docs\/b\.md:2/u);

  const { status, stdout } = await run(['decisions', 'list'], dir);
  assert.equal(status, 0);
  assert.match(stdout, /^kept\t.*\told wording: unreadable\tnew wording: yes$/mu);
  assert.match(stdout, /^problem\tdocs\/a\.md:2\t.*class "pricing"/mu);
});

test('decisions list survives a broken index and a doc it cannot read, and says so', async (t) => {
  const dir = decisionDocs(t, { 'a.md': `Rule.\n${decided()}\n`, 'gone.md': 'x\n' });
  rmSync(path.join(dir, 'docs/gone.md'));
  const { decisions, problems } = await listDecisions(dir);
  assert.deepEqual(decisions.map(({ id }) => id), ['refund-copy']);
  assert.deepEqual(problems.map(({ doc, line }) => [doc, line]), [[null, null]]);
  assert.match(problems[0].problem, /gone\.md does not exist/u);
  const empty = decisionDocs(t, { 'a.md': 'nothing\n' });
  assert.equal((await run(['decisions', 'list'], empty)).stdout, 'no decisions in 1 indexed doc\n');

  const badIndex = decisionDocs(t, { 'a.md': `Rule.\n${decided()}\n` });
  writeFileSync(path.join(badIndex, '.aidrian/knowledge/20-broken.json'), '{ not json');
  const broken = await listDecisions(badIndex);
  assert.deepEqual(broken.decisions.map(({ id }) => id), ['refund-copy'], 'the good index still lists');
  assert.deepEqual(broken.problems.map(({ doc, line }) => [doc, line]), [[null, null]]);
  assert.match(broken.problems[0].problem, /20-broken\.json/u);
});

test('decisions list says so when a doc cannot be read', { skip: process.getuid?.() === 0 && `${SKIP_REQUIRES}a non-root user, since root reads every file` }, async (t) => {
  const dir = decisionDocs(t, { 'a.md': `Rule.\n${decided()}\n`, 'locked.md': 'secret\n' });
  const locked = path.join(dir, 'docs/locked.md');
  chmodSync(locked, 0o000);
  const { decisions, problems } = await listDecisions(dir);
  assert.deepEqual(decisions.map(({ id }) => id), ['refund-copy']);
  assert.deepEqual(problems.map(({ doc, line }) => [doc, line]), [['docs/locked.md', null]]);
  assert.match(problems[0].problem, /cannot read the doc: EACCES/u);
});

// `decisionDocs` as a git repository on `main`, with its docs committed, and `git` run in it.
function decisionRepo(t, docs) {
  const dir = decisionDocs(t, docs);
  const git = (...args) => {
    const out = spawnSync('git', ['-C', dir, '-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
    assert.equal(out.status, 0, out.stderr);
    return out.stdout.trim();
  };
  git('init', '-q', '-b', 'main');
  git('add', '.');
  git('commit', '-q', '-m', 'docs');
  return { dir, git };
}

test('decisions list --added-since parses both ends: new markers, however written, and no quote, inherited marker, or uncommitted one', async (t) => {
  const inherited = decided('inherited');
  const movedAway = decided('moved-away');
  const oldBroken = DECISION.replaceAll('refund-copy', 'old-broken').replace('date=2026-01-01', 'date=soon');
  const { dir, git } = decisionRepo(t, { 'a.md': `Rule.\n${inherited}\n\nRule.\n${oldBroken}\n`, 'b.md': `Rule.\n${movedAway}\n` });
  git('checkout', '-q', '-b', 'feature');
  const indented = '<!-- aidrian:decision id=indented status=unconfirmed class=copy domain=ux date=2026-01-01 pr=41 -->';
  const indentedWording = NEW_WORDING.replace('refund-copy', 'indented').replace('Rule.', '- Nested rule.');
  const settled = decided('settled').replace('unconfirmed', 'confirmed');
  const bad = DECISION.replaceAll('refund-copy', 'bad-class').replace('class=copy', 'class=pricing');
  writeFileSync(path.join(dir, 'docs/a.md'), [
    'Rule.', inherited.replace('unconfirmed', 'confirmed'), '', 'Rule.', oldBroken, '', '- Nested rule.', `  ${indented}`, `  ${indentedWording}`, '', 'Rule.', settled, '',
    'Rule.', bad, '', '```md', DECISION.replaceAll('refund-copy', 'fenced'), '```', `Write \`${DECISION.replaceAll('refund-copy', 'spanned')}\`.`, '',
  ].join('\n'));
  writeFileSync(path.join(dir, 'docs/b.md'), 'Nothing here now.\n');
  writeFileSync(path.join(dir, 'docs/c.md'), `Rule.\n${movedAway}\n`);
  const index = path.join(dir, '.aidrian/knowledge/10-docs.json');
  const entries = { 'a.md': { summary: 'a rules', tags: [] }, 'b.md': { summary: 'b rules', tags: [] }, 'c.md': { summary: 'c rules', tags: [] } };
  writeFileSync(index, JSON.stringify({ dir: 'docs', description: 'The rules.', docs: entries }));
  git('add', '.');
  git('commit', '-q', '-m', 'decide');
  writeFileSync(path.join(dir, 'docs/b.md'), `Rule.\n${decided('uncommitted')}\n`);

  const { status, stdout, stderr } = await run(['decisions', 'list', '--added-since', 'main', '--json'], dir, { ...process.env, PATH: noGh(t) });
  assert.deepEqual([status, stderr], [0, '']);
  const out = JSON.parse(stdout);
  assert.deepEqual(out.decisions.map(({ id, status: state, doc, line }) => [id, state, doc, line]), [['indented', 'unconfirmed', 'docs/a.md', 9], ['settled', 'confirmed', 'docs/a.md', 13]]);
  const own = out.problems.filter(({ inherited }) => !inherited);
  assert.deepEqual(own.map(({ doc, line }) => [doc, line]), [['docs/a.md', 17]], 'only the branch\'s own problem');
  assert.match(own[0].problem, /class "pricing"/u);
  assert.deepEqual(out.problems.filter(({ inherited }) => inherited).map(({ doc, line, inherited }) => [doc, line, inherited]), [['docs/a.md', 6, true]], 'the one the merge base has');
  assert.equal(out.pullRequest, null);

  const text = await run(['decisions', 'list', '--added-since', 'main'], dir, { ...process.env, PATH: noGh(t) });
  assert.match(text.stdout, /^indented\tunconfirmed\t/mu);
  assert.match(text.stdout, /^problem\tdocs\/a\.md:17\t/mu);
  git('checkout', '-q', '--', 'docs/b.md');
  git('checkout', '-q', 'main');
  assert.match((await run(['decisions', 'list', '--added-since', 'main'], dir, { ...process.env, PATH: noGh(t) })).stdout, /^problem\tdocs\/a\.md:6\tdate "soon".*\tinherited\n$/u, 'on main, only what it inherited');
  const clean = decisionRepo(t, { 'a.md': `Rule.\n${decided('kept')}\n` });
  assert.equal((await run(['decisions', 'list', '--added-since', 'main'], clean.dir, { ...process.env, PATH: noGh(t) })).stdout, 'no decisions added since main\n');
  for (const ref of ['no-such-ref', '--output=x']) {
    const { status: code, stderr: said } = await run(['decisions', 'list', `--added-since=${ref}`], dir);
    assert.equal(code, 1, ref);
    assert.match(said, /cannot compare this branch with/u, ref);
  }
});

test('decisions list --added-since prints the empty result in a repository with no project folder, so pr-write publishes there', async (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-cli-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => assert.equal(spawnSync('git', ['-C', dir, '-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).status, 0);
  git('init', '-q', '-b', 'main');
  writeFileSync(path.join(dir, 'README.md'), 'No project folder here.\n');
  git('add', '.');
  git('commit', '-q', '-m', 'first');
  git('switch', '-q', '-c', 'feature');
  const env = { ...process.env, PATH: noGh(t) };
  const json = await run(['decisions', 'list', '--added-since', 'main', '--json'], dir, env);
  assert.deepEqual([json.status, json.stderr], [0, '']);
  assert.deepEqual(JSON.parse(json.stdout), { decisions: [], settled: [], removed: [], problems: [], pullRequest: null, queue: 'pr-body' });
  assert.deepEqual([(await run(['decisions', 'list', '--added-since', 'main'], dir, env)).stdout], ['no decisions added since main\n']);

  const unclear = await run(['decisions', 'list', '--added-since', 'no-such-branch', '--json'], dir, env);
  assert.deepEqual([unclear.status, unclear.stdout], [1, ''], 'an unclear base still stops pr-write');
  assert.match(unclear.stderr, /cannot compare this branch with "no-such-branch"/u);
  assert.equal((await run(['decisions', 'list', '--json'], dir, env)).status, 1, 'the full list still needs a project');
});

test('decisions list --added-since prints the base branch\'s decisions.record.queue: no working-copy edit or branch commit changes it', async (t) => {
  const queue = async (dir) => JSON.parse((await run(['decisions', 'list', '--added-since', 'main', '--json'], dir, { ...process.env, PATH: noGh(t) })).stdout).queue;
  const held = decisionsRepo(t, { record: { queue: 'report' } });
  held.git('switch', '-q', '-c', 'feature');
  assert.equal(await queue(held.dir), 'report');
  held.write({ record: { queue: 'pr-body' } });
  assert.equal(await queue(held.dir), 'report', 'an uncommitted edit');
  held.git('add', '.');
  held.git('commit', '-q', '-m', 'lower it');
  assert.equal(await queue(held.dir), 'report', 'a commit on the branch');

  const listed = decisionsRepo(t, {});
  listed.git('switch', '-q', '-c', 'feature');
  assert.equal(await queue(listed.dir), 'pr-body', 'the default');
  listed.write({ record: { queue: 'report' } });
  listed.git('add', '.');
  listed.git('commit', '-q', '-m', 'hide them');
  assert.equal(await queue(listed.dir), 'pr-body', 'a branch cannot take its decisions out of the body');
});

test('decisions list --added-since flags a pr=none the branch added once its pull request exists, and only then', async (t) => {
  const { dir, git } = decisionRepo(t, { 'a.md': 'Rule.\n' });
  git('checkout', '-q', '-b', 'feature');
  const noNumber = decided().replace('pr=41', 'pr=none');
  const condition = 'If a case is decided but not implemented in payroll, escalate it.';
  writeFileSync(path.join(dir, 'docs/a.md'), `Rule.\n${noNumber}\n\nRule.\n${decided('numbered')}\n\n${condition}\n${decided('condition').replace('Rule.', condition)}\n`);
  git('add', '.');
  git('commit', '-q', '-m', 'decide');
  const before = JSON.parse((await run(['decisions', 'list', '--added-since', 'main', '--json'], dir, { ...process.env, PATH: noGh(t) })).stdout);
  assert.deepEqual([before.problems, before.pullRequest, before.decisions.length], [[], null, 3], 'gh has no answer: nothing to flag');
  assert.equal(before.decisions[2].newWording, condition, 'words about a build state in a rule are no problem');
  const after = JSON.parse((await run(['decisions', 'list', '--added-since', 'main', '--json'], dir, fakeGh(t, '{"number":7}'))).stdout);
  assert.equal(after.pullRequest, 7);
  assert.deepEqual(after.problems.map(({ doc, line }) => [doc, line]), [['docs/a.md', 2]]);
  assert.match(after.problems[0].problem, /"refund-copy" still says pr=none, but pull request #7 exists/u);
});

// A PATH with `gh` printing `json`, ahead of the real one.
function fakeGh(t, json) {
  const bin = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-gh-')));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\necho '${json}'\n`);
  chmodSync(path.join(bin, 'gh'), 0o755);
  return { ...process.env, PATH: `${bin}:${process.env.PATH}` };
}

// A PATH whose `gh` always fails, so no test reads a real pull request.
const noGh = (t) => {
  const bin = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-gh-')));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  writeFileSync(path.join(bin, 'gh'), '#!/bin/sh\nexit 1\n');
  chmodSync(path.join(bin, 'gh'), 0o755);
  return `${bin}:${process.env.PATH}`;
};

test('decisions list --added-since returns an inherited marker whose status the branch changed as settled, and flags a decision outside the indexed docs', async (t) => {
  const kept = decided('kept');
  const unchanged = decided('unchanged');
  const { dir, git } = decisionRepo(t, { 'a.md': `Rule.\n${kept}\n\nRule.\n${unchanged}\n` });
  mkdirSync(path.join(dir, 'notes'));
  writeFileSync(path.join(dir, 'notes/inherited.md'), `Rule.\n${decided('in-notes')}\n`);
  git('add', '.');
  git('commit', '-q', '-m', 'notes');
  git('checkout', '-q', '-b', 'feature');
  writeFileSync(path.join(dir, 'docs/a.md'), `Rule.\n${kept.replace('unconfirmed', 'confirmed')}\n\nRule.\n${unchanged}\n`);
  writeFileSync(path.join(dir, 'notes/new.md'), `Rule.\n${decided('stray')}\n\n\`\`\`md\n${DECISION.replaceAll('refund-copy', 'quoted')}\n\`\`\`\n`);
  git('add', '.');
  git('commit', '-q', '-m', 'settle');

  const env = { ...process.env, PATH: noGh(t) };
  const { status, stdout, stderr } = await run(['decisions', 'list', '--added-since', 'main', '--json'], dir, env);
  assert.deepEqual([status, stderr], [0, '']);
  const out = JSON.parse(stdout);
  assert.deepEqual(out.decisions, [], 'neither the settled one nor the stray one is a new decision of the indexed docs');
  assert.deepEqual(out.settled.map(({ id, status: state, was, doc, line }) => [id, state, was, doc, line]), [['kept', 'confirmed', 'unconfirmed', 'docs/a.md', 2]]);
  assert.deepEqual(out.problems.map(({ doc, line }) => [doc, line]), [['notes/new.md', 2]], 'not the quoted one, nor the one the branch inherited');
  assert.match(out.problems[0].problem, /"stray" is in a doc no knowledge index lists: markers belong in an indexed doc/u);

  const text = (await run(['decisions', 'list', '--added-since', 'main'], dir, env)).stdout;
  assert.match(text, /^kept\tconfirmed\t.*\tsettled, was unconfirmed$/mu);
  assert.match(text, /^problem\tnotes\/new\.md:2\t/mu);
  assert.deepEqual(out.removed, [], 'nothing left the indexed docs, and the inherited marker of an unindexed file stays there');
});

test('decisions list --added-since returns what no indexed doc at HEAD holds as removed, an undone marker too, with its status at the base', async (t) => {
  const gone = decided('gone').replace('unconfirmed', 'confirmed');
  const { dir, git } = decisionRepo(t, { 'a.md': `Rule.\n${decided('undone')}\n\nRule.\n${gone}\n\nRule.\n${decided('stays')}\n`, 'b.md': 'Other.\n' });
  git('checkout', '-q', '-b', 'feature');
  const env = { ...process.env, PATH: noGh(t) };
  assert.equal((await run(['decisions', 'undo', 'undone'], dir, env)).status, 0);
  const moved = readFileSync(path.join(dir, 'docs/a.md'), 'utf8').replace(`Rule.\n${gone}\n\n`, '');
  writeFileSync(path.join(dir, 'docs/a.md'), moved);
  git('add', '.');
  git('commit', '-q', '-m', 'undo');
  const { status, stdout, stderr } = await run(['decisions', 'list', '--added-since', 'main', '--json'], dir, env);
  assert.deepEqual([status, stderr], [0, '']);
  const out = JSON.parse(stdout);
  assert.deepEqual(out.removed, [{ id: 'undone', status: 'unconfirmed', doc: 'docs/a.md' }, { id: 'gone', status: 'confirmed', doc: 'docs/a.md' }]);
  assert.deepEqual(out.decisions, [], 'nothing new');
  assert.match((await run(['decisions', 'list', '--added-since', 'main'], dir, env)).stdout, /^undone\tunconfirmed\tremoved from docs\/a\.md$/mu);
});

test('decisions list --added-since blanks only a valid status and pr: a line the branch made invalid is its own problem', async (t) => {
  const inherited = decided('inherited');
  const broken = decided('old-broken').replace('status=unconfirmed', 'status=pending');
  const { dir, git } = decisionRepo(t, { 'a.md': `Rule.\n${inherited}\n\nRule.\n${broken}\n\nRule.\n${decided('good-pr')}\n` });
  git('checkout', '-q', '-b', 'feature');
  writeFileSync(path.join(dir, 'docs/a.md'), `Rule.\n${inherited.replace('status=unconfirmed', 'status=approved')}\n\nRule.\n${broken}\n\nRule.\n${decided('good-pr').replace('pr=41', 'pr=#41')}\n`);
  git('add', '.');
  git('commit', '-q', '-m', 'break');
  const out = JSON.parse((await run(['decisions', 'list', '--added-since', 'main', '--json'], dir, { ...process.env, PATH: noGh(t) })).stdout);
  const problems = out.problems.filter(({ problem }) => /status "|pr "/u.test(problem)).map(({ line, problem, inherited }) => [line, problem.split(' ').slice(0, 2).join(' '), inherited ?? false]);
  assert.deepEqual(problems, [[2, 'status "approved"', false], [6, 'status "pending"', true], [10, 'pr "#41"', false]], 'the status the branch inherited broken is marked');
});

test('list and check report wording undo could no longer find, on the marker that wrote it', async (t) => {
  const dir = decisionDocs(t, { 'a.md': `Someone changed this.\n${decided('drifted')}\n` });
  writeFileSync(path.join(dir, '.gitignore'), '.aidrian.local.json\n.worktrees/\n');
  assert.match((await listDecisions(dir)).problems[0].problem, /"drifted" wrote wording found 0 times/u);
  const { status, stderr } = await run(['check'], dir);
  assert.equal(status, 0);
  assert.match(stderr, /^warning: docs\/a\.md:2: "drifted" wrote wording found 0 times/mu);
});

const optedPause = (pending, oldestDays = 100000) => ({ maxMode: 'decide-reversible', mode: 'decide-reversible', unreviewed: { remind: 'session-start', pauseDomainAt: { pending, oldestDays } } });
const freshDecision = (id) => decided(id).replace('date=2026-01-01', `date=${new Date().toISOString().slice(0, 10)}`);
const docOf = (...records) => records.map((each) => `Rule.\n${each}\n`).join('\n');

// The base on `main` includes the config and an indexed docs/a.md.
function pauseRepo(t, decisions, text) {
  const { dir, git, write } = initDecisionsRepo(t);
  write(decisions);
  mkdirSync(path.join(dir, 'docs'));
  mkdirSync(path.join(dir, '.aidrian/knowledge'));
  writeFileSync(path.join(dir, '.aidrian/knowledge/10-docs.json'), JSON.stringify({ dir: 'docs', description: 'The rules.', docs: { 'a.md': { summary: 'a rules', tags: [] } } }));
  writeFileSync(path.join(dir, 'docs/a.md'), text);
  git('add', '.');
  git('commit', '-q', '-m', 'docs');
  return { dir, git, write };
}

test('with no git at all, resolve counts the working copy\'s unconfirmed markers at either threshold', async (t) => {
  const project = (decisions, text) => {
    const dir = decisionDocs(t, { 'a.md': text });
    writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, decisions }));
    return dir;
  };
  const atCount = await resolveCopy(project(optedPause(2), docOf(freshDecision('one'), freshDecision('two'))));
  assert.deepEqual(pick(atCount), ['ask', 'domain-paused', null]);
  assert.match(atCount.reason, /2 unreviewed decisions, the pause is at 2; the markers are in docs\/a\.md/u);
  const old = await resolveCopy(project(optedPause(50, 7), docOf(decided('old-one'))));
  assert.deepEqual(pick(old), ['ask', 'domain-paused', null], 'the oldest reached the age');
  assert.match(old.reason, /the oldest unreviewed decision is \d+ days old, the pause is at 7/u);
  const below = await resolveCopy(project(optedPause(2), docOf(freshDecision('one'), freshDecision('two').replace('unconfirmed', 'confirmed'))));
  assert.deepEqual(pick(below), ['decide', 'mode', null], 'a confirmed marker does not count, as the working copy is the only record');
});

test('a marker at the merge base that the base has since removed does not count, though HEAD still holds it', async (t) => {
  const { dir, git } = pauseRepo(t, optedPause(1), docOf(freshDecision('undone-on-main')));
  git('checkout', '-q', '-b', 'feature');
  assert.equal((await resolveCopy(dir)).rule, 'domain-paused', 'on the base: it counts');
  git('checkout', '-q', 'main');
  writeFileSync(path.join(dir, 'docs/a.md'), 'Rule.\n');
  git('add', '.');
  git('commit', '-q', '-m', 'undo on main');
  git('checkout', '-q', 'feature');
  assert.match(readFileSync(path.join(dir, 'docs/a.md'), 'utf8'), /undone-on-main/u, 'HEAD still holds it');
  assert.deepEqual(pick(await resolveCopy(dir)).slice(0, 2), ['decide', 'mode']);
});

test('a tracked marker no index lists counts toward the pause: the reason names its doc, and list and check report it', async (t) => {
  const { dir, git } = pauseRepo(t, optedPause(2), docOf(freshDecision('indexed')));
  mkdirSync(path.join(dir, 'notes'));
  writeFileSync(path.join(dir, 'notes/stray.md'), docOf(freshDecision('stray')));
  writeFileSync(path.join(dir, '.gitignore'), '.aidrian.local.json\n.worktrees/\n');
  git('add', '.');
  git('commit', '-q', '-m', 'notes');
  writeFileSync(path.join(dir, 'notes/untracked.md'), docOf(freshDecision('untracked')));

  const { rule, reason } = await resolveCopy(dir);
  assert.equal(rule, 'domain-paused');
  assert.match(reason, /the markers are in docs\/a\.md, notes\/stray\.md$/u);

  const { decisions, problems } = await listDecisions(dir);
  assert.deepEqual(decisions.map(({ id }) => id), ['indexed'], 'set and undo read the indexed docs');
  assert.deepEqual(problems.map(({ doc, line }) => [doc, line]), [['notes/stray.md', 2]], 'tracked only');
  assert.match(problems[0].problem, /"stray" is in a doc no knowledge index lists: markers belong in an indexed doc/u);
  assert.match((await run(['decisions', 'list'], dir)).stdout, /^problem\tnotes\/stray\.md:2\t"stray" is in a doc/mu);
  const checked = await run(['check'], dir);
  assert.equal(checked.status, 0, checked.stderr);
  assert.match(checked.stderr, /^warning: notes\/stray\.md:2: "stray" is in a doc no knowledge index lists/mu);

  assert.equal(new Set(problems.map(({ doc }) => doc)).size, 1);
  const undone = await run(['decisions', 'undo', 'stray'], dir);
  assert.equal(undone.status, 1);
  assert.match(undone.stderr, /cannot undo "stray" at notes\/stray\.md:2: "stray" is in a doc no knowledge index lists/u);
  assert.match(undone.stderr, /^block above the marker:\n {2}Rule\.$/mu);
});

test('decisions list --added-since marks a problem inherited only when the merge base has the same problem on the same line', async (t) => {
  const stackTop = decided('top').replace(NEW_WORDING.replace('refund-copy', 'top'), NEW_WORDING.replace('refund-copy', 'top').replace('Rule.', 'Second.'));
  const stackBottom = `${DECISION.replaceAll('refund-copy', 'bottom')}\n${OLD_WORDING.replace('refund-copy', 'bottom').replace('Refunds take ten days.', 'Second.')}\n${NEW_WORDING.replace('refund-copy', 'bottom')}`;
  const base = [`Rule.\n${decided('rewords')}`, `Already moved.\n${decided('inherited')}`, `Again moved.\n${decided('grew')}`, `Rule.\n${stackTop}\n${stackBottom}`, ''].join('\n\n');
  const { dir, git } = decisionRepo(t, { 'a.md': base });
  const list = async () => JSON.parse((await run(['decisions', 'list', '--added-since', 'main', '--json'], dir, { ...process.env, PATH: noGh(t) })).stdout).problems;
  git('checkout', '-q', '-b', 'feature');
  assert.deepEqual((await list()).map(({ problem, inherited }) => [problem.split(' ')[0], inherited]), [['"inherited"', true], ['"grew"', true]], 'the branch changed nothing: both inherited, and both still listed');
  const edited = base
    .replace(`Rule.\n${decided('rewords')}`, `Reworded by the branch.\n${decided('rewords')}`)
    .replace(`Again moved.\n${decided('grew')}`, `Rule.\nRule.\n${decided('grew')}`)
    .replace('text="Second." -->\n<!-- aidrian:decision-new id=bottom', 'text="Other." -->\n<!-- aidrian:decision-new id=bottom');
  writeFileSync(path.join(dir, 'docs/a.md'), edited);
  git('add', '.');
  git('commit', '-q', '-m', 'reword');
  const rows = await list();
  const problems = rows.filter(({ inherited }) => !inherited).map(({ problem }) => problem);
  assert.equal(problems.length, 3, problems.join('\n'));
  assert.match(problems[0], /"rewords" wrote wording found 0 times/u, 'the line is inherited, the drift the branch\'s');
  assert.match(problems[1], /"grew" wrote wording found 2 times/u, 'another count is another problem');
  assert.match(problems[2], /"bottom" sits below "top", but its old wording/u);
  assert.deepEqual(rows.filter(({ inherited }) => inherited).map(({ problem }) => problem.split(' ')[0]), ['"inherited"'], 'the same problem on the same line at the merge base');

  const statusOnly = decisionRepo(t, { 'a.md': `Moved.\n${decided('settled-late')}\n` });
  statusOnly.git('checkout', '-q', '-b', 'feature');
  writeFileSync(path.join(statusOnly.dir, 'docs/a.md'), `Moved.\n${decided('settled-late').replace('pr=41', 'pr=42')}\n`);
  statusOnly.git('add', '.');
  statusOnly.git('commit', '-q', '-m', 'number');
  const [same] = JSON.parse((await run(['decisions', 'list', '--added-since', 'main', '--json'], statusOnly.dir, { ...process.env, PATH: noGh(t) })).stdout).problems;
  assert.equal(same.inherited, true, 'a valid pull request number aside');
  assert.match((await run(['decisions', 'list', '--added-since', 'main'], statusOnly.dir, { ...process.env, PATH: noGh(t) })).stdout, /^problem\tdocs\/a\.md:2\t.*\tinherited$/mu);

  // The same problem text on a line the branch added is the branch's own: the check is held to the line, not the words.
  const soon = (id) => decided(id).replace('date=2026-01-01', 'date=soon');
  const sameWords = decisionRepo(t, { 'a.md': `Rule.\n${soon('base-soon')}\n` });
  sameWords.git('checkout', '-q', '-b', 'feature');
  writeFileSync(path.join(sameWords.dir, 'docs/a.md'), `Rule.\n${soon('base-soon')}\n\nRule.\n${soon('branch-soon')}\n`);
  sameWords.git('add', '.');
  sameWords.git('commit', '-q', '-m', 'second');
  const soonRows = JSON.parse((await run(['decisions', 'list', '--added-since', 'main', '--json'], sameWords.dir, { ...process.env, PATH: noGh(t) })).stdout).problems;
  assert.deepEqual(soonRows.map(({ line, problem, inherited }) => [line, problem, inherited]), [
    [2, 'date "soon" is not a real YYYY-MM-DD date', true],
    [3, 'new wording with no decision marker directly above it', true],
    [6, 'date "soon" is not a real YYYY-MM-DD date', undefined],
    [7, 'new wording with no decision marker directly above it', undefined],
  ]);
});

test('a doc reached through a symlinked folder is no unindexed file, and a real unindexed one still reports', async (t) => {
  const { dir, git } = decisionRepo(t, { 'a.md': 'Rule.\n' });
  mkdirSync(path.join(dir, 'shared'));
  writeFileSync(path.join(dir, 'shared/a.md'), `Rule.\n${decided('linked')}\n`);
  mkdirSync(path.join(dir, 'notes'));
  writeFileSync(path.join(dir, 'notes/other.md'), `Rule.\n${decided('other')}\n`);
  rmSync(path.join(dir, 'docs'), { recursive: true });
  symlinkSync('shared', path.join(dir, 'docs'));
  git('add', '.');
  git('commit', '-q', '-m', 'link');
  const { decisions, problems } = await listDecisions(dir);
  assert.deepEqual(decisions.map(({ id, doc }) => [id, doc]), [['linked', 'docs/a.md']]);
  assert.deepEqual(problems.map(({ doc, line }) => [doc, line]), [['notes/other.md', 2]], 'shared/a.md is the indexed doc, by its real path');
});

test('when git grep fails, list notes that unindexed markers went unscanned and still exits 0; with no git there is no note', async (t) => {
  const { dir } = decisionRepo(t, { 'a.md': `Rule.\n${decided()}\n` });
  const failing = fake(t, 'case " $* " in *" grep "*) exit 3;; esac');
  const json = await run(['decisions', 'list', '--json'], dir, failing);
  assert.deepEqual([json.status, json.stderr], [0, '']);
  const out = JSON.parse(json.stdout);
  assert.deepEqual(out.decisions.map(({ id }) => id), ['refund-copy']);
  assert.deepEqual(out.notes, ['markers in files no index lists could not be scanned: git grep failed']);
  const text = await run(['decisions', 'list'], dir, failing);
  assert.equal(text.status, 0);
  assert.match(text.stdout, /^note\tmarkers in files no index lists could not be scanned: git grep failed$/mu);
  assert.deepEqual((await listDecisions(dir)).notes, [], 'git answers: no note');
  const plain = decisionDocs(t, { 'a.md': '# Nothing here\n' });
  assert.deepEqual((await listDecisions(plain)).notes, [], 'no git at all');
  assert.equal((await run(['decisions', 'list'], plain)).stdout, 'no decisions in 1 indexed doc\n');
  const empty = decisionRepo(t, { 'a.md': '# Nothing here\n' });
  assert.equal((await run(['decisions', 'list'], empty.dir, failing)).stdout, 'no decisions in 1 indexed doc\nnote\tmarkers in files no index lists could not be scanned: git grep failed\n');
});

test('decisions resolve pauses a domain at either threshold, counting the base and what the branch added, and no working-copy edit lifts it', async (t) => {
  const opted = optedPause(2);

  const { dir, git } = pauseRepo(t, opted, docOf(freshDecision('one'), freshDecision('two')));
  git('checkout', '-q', '-b', 'feature');
  const atCount = await resolveCopy(dir);
  assert.deepEqual([atCount.authority, atCount.rule], ['ask', 'domain-paused'], 'two on the base, at the count');
  assert.match(atCount.reason, /ux is paused: 2 unreviewed decisions, the pause is at 2/u);

  const file = path.join(dir, 'docs/a.md');
  writeFileSync(file, docOf(freshDecision('one').replace('unconfirmed', 'confirmed'), freshDecision('two').replace('unconfirmed', 'confirmed')));
  assert.equal((await resolveCopy(dir)).rule, 'domain-paused', 'an uncommitted status edit does not lift it');
  writeFileSync(file, 'Nothing here now.\n');
  assert.equal((await resolveCopy(dir)).rule, 'domain-paused', 'nor does deleting the markers');
  git('checkout', '-q', '--', 'docs/a.md');
  writeFileSync(file, docOf(freshDecision('one').replace('unconfirmed', 'confirmed'), freshDecision('two').replace('unconfirmed', 'confirmed')));
  git('add', '.');
  git('commit', '-q', '-m', 'settle on the branch');
  assert.equal((await resolveCopy(dir)).rule, 'domain-paused', 'nor does a commit on the branch: only the base branch counts');
  git('checkout', '-q', 'main');
  git('merge', '-q', '--ff-only', 'feature');
  assert.deepEqual(pick(await resolveCopy(dir)).slice(0, 2), ['decide', 'mode'], 'the answer on the base branch lifts it');

  const branch = pauseRepo(t, opted, docOf(freshDecision('one')));
  assert.equal((await resolveCopy(branch.dir)).authority, 'decide', 'one on the base is below the count');
  branch.git('checkout', '-q', '-b', 'feature');
  writeFileSync(path.join(branch.dir, 'docs/a.md'), docOf(freshDecision('one'), freshDecision('added').replace('unconfirmed', 'confirmed')));
  assert.equal((await resolveCopy(branch.dir)).authority, 'decide', 'an uncommitted marker is not yet the branch\'s');
  branch.git('add', '.');
  branch.git('commit', '-q', '-m', 'decide');
  assert.equal((await resolveCopy(branch.dir)).rule, 'domain-paused', 'a marker the branch committed counts, whatever status it wrote');

  const elsewhere = await run(['decisions', 'resolve', '--domain', 'product', '--class', 'copy', '--reversible', 'no,no,no,no'], branch.dir);
  assert.equal(JSON.parse(elsewhere.stdout).authority, 'decide', 'another domain pauses only itself');

  const aged = pauseRepo(t, { ...opted, unreviewed: { remind: 'session-start', pauseDomainAt: { pending: 50, oldestDays: 7 } } }, docOf(decided('old-one')));
  const old = await resolveCopy(aged.dir);
  assert.deepEqual([old.authority, old.rule], ['ask', 'domain-paused'], 'the oldest reached the age');
  assert.match(old.reason, /the oldest unreviewed decision is \d+ days old, the pause is at 7/u);

  const off = pauseRepo(t, { ...opted, unreviewed: { remind: 'session-start', pauseDomainAt: null } }, docOf(freshDecision('one'), freshDecision('two')));
  assert.equal((await resolveCopy(off.dir)).authority, 'decide', 'null turns the pause off');

  const stalled = await run(['decisions', 'resolve', '--domain', 'ux', '--class', 'copy', '--reversible', 'no,no,no,no'], aged.dir, fake(t, 'case " $* " in *" grep "*) exit 3;; esac'));
  assert.deepEqual(pick(JSON.parse(stalled.stdout)).slice(0, 2), ['ask', 'no-base'], 'git failing on the markers asks');
});

test('check warns about a marker it cannot read and still passes, and reports nothing for a good one', async (t) => {
  const dir = decisionDocs(t, { 'a.md': `Rule.\n${decided()}\n\nRule.\n${DECISION.replaceAll('refund-copy', 'bad-class').replace('class=copy', 'class=pricing')}\n` });
  writeFileSync(path.join(dir, '.gitignore'), '.aidrian.local.json\n.worktrees/\n');
  const { status, stdout, stderr } = await run(['check'], dir);
  assert.equal(status, 0, stderr);
  assert.match(stdout, /^ok: /u);
  assert.match(stderr, /^warning: docs\/a\.md:6: class "pricing" is no class of decisions\.json or config\.json decisions\.classes$/mu);
  assert.doesNotMatch(stderr, /docs\/a\.md:2/u);
});

test('decisions set refuses a tracked doc in a guarded main checkout, names the worktree command, and honours the override', async (t) => {
  const { dir, git } = decisionRepo(t, { 'a.md': `Rule.\n${decided()}\n` });
  const config = path.join(dir, '.aidrian/config.json');
  writeFileSync(config, JSON.stringify({ version: 1, git: { mainCheckout: { guard: true } } }));
  writeFileSync(path.join(dir, '.gitignore'), '.worktrees/\n');
  git('add', '.');
  git('commit', '-q', '-m', 'guard');
  const file = path.join(dir, 'docs/a.md');
  const before = readFileSync(file, 'utf8');
  const { AIDRIAN_ALLOW_MAIN_WRITE: _, ...env } = process.env;

  const refused = await run(['decisions', 'set', 'refund-copy', 'confirmed'], dir, env);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /aidrian worktree new <branch>/u);
  assert.match(refused.stderr, /AIDRIAN_ALLOW_MAIN_WRITE=1/u);
  assert.equal(readFileSync(file, 'utf8'), before);

  const tree = path.join(dir, '.worktrees/task');
  git('worktree', 'add', '-q', '-b', 'task', tree);
  assert.equal((await run(['decisions', 'set', 'refund-copy', 'confirmed'], tree, env)).status, 0, 'a task worktree passes');
  assert.match(readFileSync(path.join(tree, 'docs/a.md'), 'utf8'), /status=confirmed/u);
  assert.equal(readFileSync(file, 'utf8'), before);

  assert.equal((await run(['decisions', 'set', 'refund-copy', 'confirmed'], dir, { ...env, AIDRIAN_ALLOW_MAIN_WRITE: '1' })).status, 0, 'the override');
  assert.match(readFileSync(file, 'utf8'), /status=confirmed/u);

  writeFileSync(config, JSON.stringify({ version: 1, git: { mainCheckout: { guard: true, allowWrites: ['docs/*.md'] } } }));
  assert.equal((await run(['decisions', 'set', 'refund-copy', 'rejected'], dir, env)).status, 0, 'allowWrites');
});

test('decisions list reads this repository\'s docs with no problem: their examples are quotes', async () => {
  assert.deepEqual((await listDecisions(ROOT)).problems, []);
});

test('decisions set rewrites only that marker\'s status, byte for byte, and reads back', async (t) => {
  // A byte that is not UTF-8, and CRLF lines, must survive the write.
  const other = DECISION.replaceAll('refund-copy', 'other-one');
  const otherWording = NEW_WORDING.replaceAll('refund-copy', 'other-one').replace('Rule.', 'Above.');
  const before = Buffer.concat([Buffer.from(`# Caf`), Buffer.from([0xe9]), Buffer.from(`\r\nAbove.\r\n${other}\r\n${otherWording}\r\n\r\nRule.\r\n${DECISION}\r\n${OLD_WORDING}\r\n${NEW_WORDING}\r\nlast, no newline`)]);
  const dir = decisionDocs(t, { 'a.md': before });
  const file = path.join(dir, 'docs/a.md');

  const { status, stdout, stderr } = await run(['decisions', 'set', 'refund-copy', 'confirmed'], dir);
  assert.deepEqual([status, stderr], [0, '']);
  assert.match(stdout, /docs\/a\.md:7: refund-copy confirmed \(was unconfirmed\)/u);
  assert.deepEqual(readFileSync(file), Buffer.from(before.toString('latin1').replace(`Rule.\r\n${DECISION}`, `Rule.\r\n${DECISION.replace('unconfirmed', 'confirmed')}`), 'latin1'));
  const listed = (await listDecisions(dir)).decisions;
  assert.deepEqual(listed.map(({ id, status: state }) => [id, state]), [['other-one', 'unconfirmed'], ['refund-copy', 'confirmed']]);
  assert.equal(listed[1].oldWording, 'Refunds take ten days.', 'the old wording stays on record for undo');

  const again = await run(['decisions', 'set', 'refund-copy', 'confirmed'], dir);
  assert.equal(again.status, 0);
  assert.match(again.stdout, /already confirmed/u);
  assert.equal((await run(['decisions', 'set', 'refund-copy', 'rejected', '--project', dir], ROOT)).status, 0);
  assert.equal((await listDecisions(dir)).decisions[1].status, 'rejected');
});

test('decisions set refuses a bad status, an unknown or malformed id, and a repeated id, and writes nothing', async (t) => {
  const twice = decided('twice');
  const badId = DECISION.replaceAll('refund-copy', 'Bad_Id');
  const docs = { 'a.md': `Rule.\n${decided()}\n\nRule.\n${twice}\n\nRule.\n${DECISION.replaceAll('refund-copy', 'broken').replace('date=2026-01-01', 'date=soon')}\n\nRule.\n${badId}\n`, 'b.md': `Rule.\n${twice}\n` };
  const dir = decisionDocs(t, docs);
  const bad = [
    [['decisions', 'set'], /set needs an id and confirmed, changed, or rejected/u],
    [['decisions', 'set', 'refund-copy'], /set needs an id and confirmed, changed, or rejected/u],
    [['decisions', 'set', 'refund-copy', 'confirmed', 'extra'], /set needs an id and confirmed, changed, or rejected/u],
    [['decisions', 'set', 'refund-copy', 'unconfirmed'], /confirmed, changed, or rejected, not "unconfirmed"/u],
    [['decisions', 'set', 'no-such', 'confirmed'], /no decision marker with id "no-such".*4 marker problems/su],
    [['decisions', 'set', 'broken', 'confirmed'], /no decision marker with id "broken"/u],
    [['decisions', 'set', 'twice', 'confirmed'], /id "twice" is on 2 markers: docs\/a\.md:6, docs\/b\.md:2/u],
  ];
  for (const [args, expected] of bad) {
    const { status, stdout, stderr } = await run(args, dir);
    assert.deepEqual([status, stdout], [1, ''], args.join(' '));
    assert.match(stderr, expected, args.join(' '));
  }
  for (const [name, text] of Object.entries(docs)) assert.equal(readFileSync(path.join(dir, 'docs', name), 'utf8'), text, name);
});

test('decisions usage lists resolve, list, set, and undo, and list, set, and undo need a project', async (t) => {
  const { stderr } = await run(['decisions', 'bogus'], EXAMPLE);
  for (const form of ['aidrian decisions resolve --domain', 'aidrian decisions list', 'aidrian decisions set ID confirmed|changed|rejected', 'aidrian decisions undo ID']) assert.ok(stderr.includes(form), form);
  assert.match((await run(['--help'])).stdout, /aidrian decisions list/u);
  const away = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-cli-')));
  t.after(() => rmSync(away, { recursive: true, force: true }));
  for (const args of [['list'], ['set', 'a', 'confirmed'], ['undo', 'a']]) {
    const { status, stderr: said } = await run(['decisions', ...args], away);
    assert.equal(status, 1);
    assert.match(said, /^no project folder at or above /u);
  }
});

test('decisions resolve stops on an invalid config, keeping its error, instead of answering on defaults', async (t) => {
  const { dir, write } = decisionsRepo(t, {});
  write({ mode: 'decide' });
  const { status, stdout, stderr } = await run(['decisions', 'resolve', '--domain', 'ux', '--class', 'copy', '--reversible', 'no,no,no,no'], dir);
  assert.deepEqual([status, stdout], [1, '']);
  assert.equal(stderr, '.aidrian/config.json: "decisions.mode" must be "ask" or "decide-reversible"\n');
});

test('check warns when decisions.unreviewed has neither a reminder nor a pause, and still passes', async (t) => {
  const { dir, write } = decisionsRepo(t, { unreviewed: { remind: 'off', pauseDomainAt: null } });
  writeFileSync(path.join(dir, '.gitignore'), '.aidrian.local.json\n.worktrees/\n');
  const warned = await run(['check'], dir);
  assert.equal(warned.status, 0, warned.stderr);
  assert.match(warned.stderr, /^warning: decisions\.unreviewed: "remind" is "off" and "pauseDomainAt" is null/mu);
  write({ unreviewed: { remind: 'off' } });
  assert.doesNotMatch((await run(['check'], dir)).stderr, /decisions\.unreviewed/u, 'the default pause still stops them');
});

test('a team mode or domain above maxMode: resolve names maxMode and check warns, with and without a local file that leaves the key alone', async (t) => {
  const { dir } = decisionsRepo(t, { maxMode: 'ask', mode: 'decide-reversible', domains: { product: 'decide-reversible' } });
  writeFileSync(path.join(dir, '.gitignore'), '.aidrian.local.json\n.worktrees/\n');
  const check = async () => {
    const out = await run(['check'], dir);
    assert.equal(out.status, 0, out.stderr);
    return out.stderr;
  };
  const local = (decisions) => writeFileSync(path.join(dir, '.aidrian.local.json'), JSON.stringify({ decisions }));
  const MODE = /^warning: decisions\.mode: "decide-reversible" is above decisions\.maxMode "ask".*commit decisions\.maxMode "decide-reversible"/mu;
  const DOMAIN = /^warning: decisions\.domains\.product: "decide-reversible" is above decisions\.maxMode "ask"/mu;

  assert.deepEqual(pick(await resolveCopy(dir)).slice(0, 2), ['ask', 'maxMode'], 'no local file');
  assert.match(await check(), MODE);
  assert.match(await check(), DOMAIN);

  local({ unreviewed: { remind: 'session-start' } });
  assert.deepEqual(pick(await resolveCopy(dir)).slice(0, 2), ['ask', 'maxMode'], 'a local file that leaves mode alone');
  assert.match(await check(), MODE);
  assert.match(await check(), DOMAIN);

  local({ mode: 'decide-reversible' });
  assert.deepEqual(pick(await resolveCopy(dir)).slice(0, 2), ['ask', 'mode'], 'a local file that sets mode is held down');
  assert.doesNotMatch(await check(), MODE);
  assert.match(await check(), DOMAIN, 'the key the local file left alone still warns');
});

test('check warns for an escalateDocs entry with no exact tracked path, for a typo and a case difference, and still passes', async (t) => {
  const escalateDocs = ['docs/pricing.md', 'docs/pricng.md', 'docs/Pricing.md', 'docs/legal/', 'docs/terms.md#refunds', 'docs/LEGAL/', 'docs/later.md', 'docs/café.md'];
  const { dir, git } = decisionsRepo(t, { escalateDocs });
  writeFileSync(path.join(dir, '.gitignore'), '.aidrian.local.json\n.worktrees/\n');
  mkdirSync(path.join(dir, 'docs/legal'), { recursive: true });
  for (const file of ['pricing.md', 'terms.md', 'legal/a.md', 'café.md']) writeFileSync(path.join(dir, 'docs', file), '# Doc\n');
  writeFileSync(path.join(dir, 'docs/later.md'), 'on disk, not tracked\n');
  git('add', 'docs/pricing.md', 'docs/terms.md', 'docs/legal/a.md', 'docs/café.md');
  const { status, stderr } = await run(['check'], dir);
  assert.equal(status, 0, stderr);
  const named = [...stderr.matchAll(/^warning: decisions\.escalateDocs: "([^"]+)" matches no tracked path/gmu)].map((match) => match[1]);
  assert.deepEqual(named, ['docs/pricng.md', 'docs/Pricing.md', 'docs/LEGAL/', 'docs/later.md'], 'a non-ASCII path git would quote matches too');

  // Past the 1 MiB a spawn buffers by default, a listing that is cut off would hide the warning.
  const large = fake(t, `case " $* " in *" ls-files "*) head -c 1200000 /dev/zero | tr '\\000' x; printf '\\000docs/pricing.md\\000'; exit 0;; esac`);
  const listedLong = [...(await run(['check'], dir, large)).stderr.matchAll(/escalateDocs: "([^"]+)"/gmu)].map((match) => match[1]);
  assert.ok(listedLong.includes('docs/pricng.md'), 'a listing over 1 MiB is still read');
  assert.ok(!listedLong.includes('docs/pricing.md'), 'to its end');

  const below = path.join(dir, 'apps/web');
  mkdirSync(path.join(below, '.aidrian'), { recursive: true });
  mkdirSync(path.join(below, 'docs'));
  writeFileSync(path.join(below, '.aidrian/config.json'), JSON.stringify({ version: 1, decisions: { escalateDocs: ['docs/own.md', 'docs/pricing.md'] } }));
  writeFileSync(path.join(below, '.gitignore'), '.aidrian.local.json\n.worktrees/\n');
  writeFileSync(path.join(below, 'docs/own.md'), '# Own\n');
  git('add', 'apps/web/docs/own.md');
  const nested = await run(['check'], below);
  assert.deepEqual([...nested.stderr.matchAll(/escalateDocs: "([^"]+)"/gmu)].map((match) => match[1]), ['docs/pricing.md'], 'paths are from the project root');

  const plain = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-cli-')));
  t.after(() => rmSync(plain, { recursive: true, force: true }));
  mkdirSync(path.join(plain, '.aidrian'));
  writeFileSync(path.join(plain, '.aidrian/config.json'), JSON.stringify({ version: 1, decisions: { escalateDocs: ['docs/none.md'] } }));
  assert.doesNotMatch((await run(['check'], plain)).stderr, /escalateDocs/u, 'outside git, nothing says what is tracked');
});

// A git repository whose config.json still uses the old `pr` group, and a `gh` on the PATH that reports one skipped e2e
// check: with the defaults in place of `requiredChecks`, `aidrian pr checks` would call that ready.
function renamedPolicy(t) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-cli-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  spawnSync('git', ['init', '-q', dir]);
  mkdirSync(path.join(dir, '.aidrian'));
  const config = (value) => writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify(value));
  config({ version: 1, pr: { requiredChecks: ['e2e'] } });
  mkdirSync(path.join(dir, 'bin'));
  // `pr view` answers the head read `aidrian pr checks` makes before the rows, `pr checks` the rows themselves.
  const view = JSON.stringify({ number: 1, headRefOid: 'a'.repeat(40), isDraft: false });
  writeFileSync(path.join(dir, 'bin/gh'), `#!/bin/sh\ncase "$2" in\nview) echo '${view}' ;;\n*) echo '${JSON.stringify([{ name: 'e2e', state: 'SKIPPED' }])}' ;;\nesac\n`);
  chmodSync(path.join(dir, 'bin/gh'), 0o755);
  writeFileSync(path.join(dir, '.gitignore'), '.aidrian.local.json\n.worktrees/\nbin/\n');
  const state = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-cli-state-')));
  t.after(() => rmSync(state, { recursive: true, force: true }));
  const env = { ...process.env, PATH: `${path.join(dir, 'bin')}${path.delimiter}${process.env.PATH}`, XDG_STATE_HOME: state };
  return { dir, config, env };
}

const RENAMED = '.aidrian/config.json: "pr" is now "github": rename the key\n';

test('pr checks refuses a config.json with errors: exit 3 with the errors, never a verdict on the defaults', async (t) => {
  const { dir, config, env } = renamedPolicy(t);
  const checks = async () => {
    const { status, stdout, stderr } = await run(['pr', 'checks', '1'], dir, env);
    return [status, stdout, stderr];
  };
  assert.deepEqual(await checks(), [3, '', RENAMED]);
  config({ version: 1 });
  assert.deepEqual(await checks(), [0, `ready: 0 pass; skipped: e2e (#1 head aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa)\n`, ''], 'the same gh on the defaults: ready');
  config({ version: 1, github: { requiredChecks: ['e2e'] } });
  assert.deepEqual(await checks(), [1, `failing: e2e=SKIPPED (required) (#1 head aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa)\n`, ''], 'renamed to github: the policy applies');
  // A head the real gh could not give is no verdict at all: the command refuses, naming the read that failed.
  writeFileSync(path.join(dir, 'bin/gh'), '#!/bin/sh\necho "gh: HTTP 401: Bad credentials" >&2\nexit 1\n');
  chmodSync(path.join(dir, 'bin/gh'), 0o755);
  const refused = await checks();
  assert.equal(refused[0], 3);
  assert.equal(refused[1], '');
  assert.match(refused[2], /^error: the head could not be read \(/u);
});

test('every command that reads config.json stops on its errors before it acts; one that reads none still runs', async (t) => {
  const { dir, env } = renamedPolicy(t);
  writeFileSync(path.join(dir, 'brief.md'), '# Handoff\n');
  const cases = [
    [['check'], 1],
    [['init'], 1],
    [['state'], 1],
    [['commit-msg', '--message', 'feat: add a thing'], 1],
    [['lint'], 1],
    [['lesson', 'list'], 1],
    [['handoff', 'check', 'brief.md'], 2],
    [['handoff', 'continue', 'brief.md'], 2],
    [['report'], 1],
    [['pr', 'await-review', '1'], 1],
    [['pr', 'checks', '1'], 3],
    [['quorum', 'roles', 'plan'], 1],
  ];
  for (const [args, code] of cases) {
    const { status, stdout, stderr } = await run(args, dir, env);
    assert.deepEqual([status, stdout, stderr], [code, '', RENAMED], args.join(' '));
  }
  const worktree = await run(['worktree', 'new', 'feat/x', '--plan'], dir, env);
  assert.equal(worktree.status, 1);
  assert.deepEqual(JSON.parse(worktree.stdout), {
    status: 'blocked',
    phase: 'config',
    reason: RENAMED.trimEnd(),
    next_step: 'Fix config.json; aidrian check lists every problem.',
  });
  assert.equal((await run(['pr', 'disposition', '--severity', 'critical'], dir, env)).status, 0, 'disposition reads no config');
});

test('bin/aidrian and bin/aidrian-knowledge run through a symlink, and a chain of them, from another folder', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aidrian-bin-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const name of ['aidrian', 'aidrian-knowledge']) {
    mkdirSync(path.join(dir, 'a'), { recursive: true });
    symlinkSync(path.join(ROOT, 'plugins/aidrian/bin', name), path.join(dir, 'a', name));
    symlinkSync(path.join('a', name), path.join(dir, name));
    for (const link of [path.join(dir, 'a', name), path.join(dir, name)]) {
      // As a process: a symlink to the program, or a chain of them, resolves only when the program starts as one.
      const { status, stderr } = spawnSync(link, ['--help'], { cwd: EXAMPLE, encoding: 'utf8' });
      assert.equal(status, 0, `${link}: ${stderr}`);
    }
  }
});

const OPTED = { maxMode: 'decide-reversible', mode: 'decide-reversible' };
const resolveClass = async (dir, kind, ...more) => JSON.parse((await run(['decisions', 'resolve', '--domain', 'ux', '--class', kind, '--reversible', 'no,no,no,no', ...more], dir)).stdout);

test('decisions.classes: resolve and --vocab read the base branch\'s, so a working-copy edit adds no class', async (t) => {
  const { dir, write } = decisionsRepo(t, { ...OPTED, classes: { 'pricing-page': 'the words of the pricing page' } });
  assert.deepEqual(pick(await resolveClass(dir, 'pricing-page')).slice(0, 2), ['decide', 'mode']);
  const vocab = JSON.parse((await run(['decisions', 'resolve', '--vocab'], dir)).stdout);
  assert.deepEqual(vocab.classes['pricing-page'], { floor: false, definition: 'the words of the pricing page' });
  assert.equal(vocab.classes.money.floor, true);

  write({ ...OPTED, classes: { 'pricing-page': 'the words of the pricing page', edited: 'added in the working copy' } });
  assert.deepEqual(pick(await resolveClass(dir, 'edited')).slice(0, 2), ['ask', 'unknown-class']);
  assert.equal(JSON.parse((await run(['decisions', 'resolve', '--vocab'], dir)).stdout).classes.edited, undefined);
});

test('a marker of a project class counts toward the pause, lists, and is set and undone', async (t) => {
  const marker = (id) => decided(id).replace('class=copy', 'class=pricing-page').replace('date=2026-01-01', `date=${new Date().toISOString().slice(0, 10)}`);
  const { dir } = pauseRepo(t, { ...optedPause(1), classes: { 'pricing-page': 'the words of the pricing page' } }, `Rule.\n${marker('one')}\n\nRule.\n${marker('two')}\n`);
  assert.equal((await resolveClass(dir, 'copy')).rule, 'domain-paused');
  const { decisions, problems } = await listDecisions(dir);
  assert.deepEqual([decisions.map(({ id, class: kind }) => [id, kind]), problems], [[['one', 'pricing-page'], ['two', 'pricing-page']], []]);
  assert.equal((await run(['decisions', 'set', 'two', 'confirmed'], dir)).status, 0);
  assert.equal((await run(['decisions', 'undo', 'one'], dir)).status, 0);
  assert.deepEqual((await listDecisions(dir)).decisions.map(({ id, status }) => [id, status]), [['two', 'confirmed']]);
});

test('resolve prints what an unattended run does, from the base branch alone', async (t) => {
  const { dir, write } = decisionsRepo(t, { escalate: ['layout'], escalateDocs: ['docs/pricing.md'] });
  const answer = async (kind, ...more) => (await resolveClass(dir, kind, ...more)).unattended;
  assert.equal(await answer('copy'), 'safe-default', 'the default: any other ask');
  assert.equal(await answer('layout'), 'park', 'escalate');
  assert.equal(await answer('copy', '--doc', 'docs/pricing.md'), 'park', 'escalateDocs');
  assert.equal(await answer('money'), 'park', 'a floor class');
  write({ escalate: [], escalateDocs: [], unattended: { safeDefaults: 'all' } });
  assert.equal(await answer('layout'), 'park', 'a working-copy edit lowers nothing');
  assert.equal(await answer('money'), 'park', 'a working-copy edit raises nothing');

  const all = decisionsRepo(t, { escalate: ['layout'], unattended: { safeDefaults: 'all' } });
  assert.equal((await resolveClass(all.dir, 'money')).unattended, 'safe-default', 'all: only what the project listed');
  assert.equal((await resolveClass(all.dir, 'layout')).unattended, 'park');

  const opted = decisionsRepo(t, OPTED);
  assert.equal((await resolveClass(opted.dir, 'copy')).unattended, null, 'under decide there is nothing to park');

  const bad = decisionsRepo(t, { unattended: { safeDefaults: 'every' } });
  writeFileSync(path.join(bad.dir, '.aidrian/config.json'), JSON.stringify({ version: 1 }));
  const { rule, unattended } = await resolveClass(bad.dir, 'copy');
  assert.deepEqual([rule, unattended], ['mode', 'park'], 'a base block no one can read parks');

  const lost = decisionsRepo(t, OPTED);
  const stalled = fake(t, 'case "$*" in *rev-parse*) exit 128;; esac');
  const out = JSON.parse((await run(['decisions', 'resolve', '--domain', 'ux', '--class', 'copy', '--reversible', 'no,no,no,no'], lost.dir, stalled)).stdout);
  assert.deepEqual([out.rule, out.unattended], ['no-base', 'park'], 'git cannot say what the project listed');
});

// The decision rows a project's log holds, read through the same state folder the command wrote to.
const decisionRows = async (dir, env) => {
  const state = (await run(['state'], dir, env)).stdout.trim();
  let text = '';
  try {
    text = readFileSync(path.join(state, 'dispatch-log.jsonl'), 'utf8');
  } catch (error) {
    assert.equal(error.code, 'ENOENT');
  }
  return text.split('\n').filter(Boolean).map((line) => JSON.parse(line));
};
const logEnv = (t, session = 'session-1') => {
  const state = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-state-')));
  t.after(() => rmSync(state, { recursive: true, force: true }));
  return { ...process.env, XDG_STATE_HOME: state, CLAUDE_CODE_SESSION_ID: session };
};
const resolveRow = (dir, env, kind = 'copy', ...more) => run(['decisions', 'resolve', '--domain', 'ux', '--class', kind, '--reversible', 'no,no,no,no', ...more], dir, env);

test('resolve logs decision_made or decision_escalated, with the rule, domain, and class, and no doc text', async (t) => {
  const env = logEnv(t);
  const { dir } = decisionsRepo(t, { ...OPTED, escalateDocs: ['docs/secret-plan.md'] });
  assert.equal((await resolveRow(dir, env)).status, 0);
  assert.equal((await resolveRow(dir, env, 'copy', '--doc', 'docs/secret-plan.md')).status, 0);
  const [made, escalated] = await decisionRows(dir, env);
  assert.deepEqual({ ...made, ts: null, key: null }, { event: 'decision_made', ts: null, session_id: 'session-1', rule: 'mode', domain: 'ux', class: 'copy', key: null });
  assert.deepEqual([escalated.event, escalated.rule, escalated.domain, escalated.class], ['decision_escalated', 'escalate-doc', 'ux', 'copy']);
  assert.match(made.key, /^[0-9a-f]{16}$/u);
  assert.doesNotMatch(JSON.stringify(escalated), /secret-plan/u, 'the rule\'s reason names the doc, and the row leaves it out');

  assert.equal((await run(['decisions', 'resolve', '--domain', 'free text about a plan', '--class', 'a long sentence about refunds', '--reversible', 'no,no,no,no'], dir, env)).status, 0);
  const free = (await decisionRows(dir, env)).at(-1);
  assert.deepEqual([free.event, free.domain, free.class], ['decision_escalated', null, null], 'an argument that is no name stays out of the log');

  assert.equal((await run(['decisions', 'resolve', '--vocab'], dir, env)).status, 0);
  assert.equal((await decisionRows(dir, env)).length, 3, '--vocab decides nothing');
});

test('a repeated identical resolve carries the same key in a session, and any other question or session another', async (t) => {
  const env = logEnv(t);
  const { dir } = decisionsRepo(t, OPTED);
  await resolveRow(dir, env);
  await resolveRow(dir, env);
  await resolveRow(dir, env, 'layout');
  await resolveRow(dir, env, 'copy', '--doc', 'docs/a.md');
  await resolveRow(dir, { ...env, CLAUDE_CODE_SESSION_ID: 'session-2' });
  const [first, again, ...others] = (await decisionRows(dir, env)).map(({ key }) => key);
  assert.equal(first, again);
  assert.equal(new Set([first, ...others]).size, 4);
});

test('set and undo log the Human\'s answer once a doc changed, and a command that changed nothing logs nothing', async (t) => {
  const env = logEnv(t);
  const doc = [`Rule.\n${decided('kept')}`, `Rule.\n${decided('refused')}`, `Rule.\n${decided('undone')}`, `Rule.\n${decided('reworded')}`, ''].join('\n\n');
  const dir = decisionDocs(t, { 'a.md': doc });
  const events = async () => (await decisionRows(dir, env)).map(({ event, id, class: kind, domain, action, was }) => [event, id, kind, domain, action, was]);
  assert.equal((await run(['decisions', 'set', 'kept', 'confirmed'], dir, env)).status, 0);
  assert.equal((await run(['decisions', 'set', 'kept', 'confirmed'], dir, env)).status, 0, 'already confirmed');
  assert.equal((await run(['decisions', 'set', 'refused', 'rejected'], dir, env)).status, 0);
  assert.equal((await run(['decisions', 'undo', 'undone'], dir, env)).status, 0);
  assert.equal((await run(['decisions', 'undo', 'no-such'], dir, env)).status, 1);
  const changed = await run(['decisions', 'set', 'reworded', 'changed'], dir, env);
  assert.deepEqual([changed.status, changed.stdout], [0, 'docs/a.md:10: reworded confirmed (changed, was unconfirmed)\n']);
  assert.match(readFileSync(path.join(dir, 'docs/a.md'), 'utf8'), /id=reworded status=confirmed /u, 'the Human\'s wording stands, so the marker reads confirmed');
  assert.deepEqual(await events(), [
    ['decision_confirmed', 'kept', 'copy', 'ux', 'confirmed', 'unconfirmed'],
    ['decision_overridden', 'refused', 'copy', 'ux', 'rejected', 'unconfirmed'],
    ['decision_overridden', 'undone', 'copy', 'ux', 'undo', 'unconfirmed'],
    ['decision_overridden', 'reworded', 'copy', 'ux', 'changed', 'unconfirmed'],
  ]);
});

test('telemetry off writes no decision row, and a log that cannot be written fails no command', async (t) => {
  const env = logEnv(t);
  const quiet = decisionsRepo(t, OPTED);
  writeFileSync(path.join(quiet.dir, '.aidrian.local.json'), JSON.stringify({ telemetry: { enabled: false } }));
  assert.equal((await resolveRow(quiet.dir, env)).status, 0);
  assert.deepEqual(await decisionRows(quiet.dir, env), []);

  const dir = decisionDocs(t, { 'a.md': `Rule.\n${decided('one')}\n\nRule.\n${decided('two')}\n` });
  writeFileSync(path.join(dir, 'blocked'), 'a file where the state folder would go');
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: 'blocked/state' } }));
  const resolved = await resolveRow(dir, env);
  assert.deepEqual([resolved.status, resolved.stderr], [0, '']);
  assert.equal(JSON.parse(resolved.stdout).authority, 'ask');
  for (const args of [['set', 'one', 'rejected'], ['undo', 'two']]) {
    const out = await run(['decisions', ...args], dir, env);
    assert.deepEqual([out.status, out.stderr], [0, ''], args.join(' '));
  }
  assert.deepEqual((await listDecisions(dir)).decisions.map(({ id, status }) => [id, status]), [['one', 'rejected']]);
});

test('resolve outside a project folder logs nothing', async (t) => {
  const env = logEnv(t);
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-cli-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal((await resolveRow(dir, env)).status, 0);
  assert.deepEqual(await decisionRows(dir, env), []);
});

test('a commit on the base that removes a project class lifts no pause, and list reports what stays on record', async (t) => {
  const today = new Date().toISOString().slice(0, 10);
  const marker = (id) => decided(id).replace('class=copy', 'class=pricing-page').replace('date=2026-01-01', `date=${today}`);
  const opted = optedPause(1);
  const { dir, git } = pauseRepo(t, { ...opted, classes: { 'pricing-page': 'the words of the pricing page' } }, `Rule.\n${marker('one')}\n`);
  assert.equal((await resolveCopy(dir)).rule, 'domain-paused');
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, decisions: opted }));
  git('add', '.');
  git('commit', '-q', '-m', 'remove the class');
  assert.equal((await resolveCopy(dir)).rule, 'domain-paused', 'the marker is still on record');
  const { decisions, problems } = await listDecisions(dir);
  assert.deepEqual(decisions, []);
  assert.match(problems[0].problem, /class "pricing-page" is no class of decisions\.json/u);

  const noGit = decisionDocs(t, { 'a.md': `Rule.\n${marker('one')}\n` });
  writeFileSync(path.join(noGit, '.aidrian/config.json'), JSON.stringify({ version: 1, decisions: opted }));
  assert.equal((await resolveCopy(noGit)).rule, 'domain-paused', 'with no git, the working copy is the record');
});

// A repository with one marker of a project class at the merge base, on a `feature` branch.
function classRepo(t, text, decisions = { classes: { 'pricing-page': 'the words of the pricing page' } }) {
  const repo = pauseRepo(t, decisions, text);
  repo.git('checkout', '-q', '-b', 'feature');
  return repo;
}
const ownMarker = (id) => decided(id).replace('class=copy', 'class=pricing-page');

test('list --added-since on project classes: the one at the merge base stays out, the branch\'s new one lists, and no problem', async (t) => {
  const { dir, git } = classRepo(t, `Rule.\n${ownMarker('inherited')}\n`);
  assert.equal(git('rev-list', '--count', 'main'), '1');
  writeFileSync(path.join(dir, 'docs/a.md'), `Rule.\n${ownMarker('inherited')}\n\nRule.\n${ownMarker('new-one')}\n`);
  git('add', '.');
  git('commit', '-q', '-m', 'second');
  const { decisions, problems, removed, settled } = JSON.parse((await run(['decisions', 'list', '--added-since', 'main', '--json'], dir, { ...process.env, PATH: noGh(t) })).stdout);
  assert.deepEqual([decisions.map(({ id, class: kind }) => [id, kind]), problems, removed, settled], [[['new-one', 'pricing-page']], [], [], []]);
});

test('list --added-since reads each end with its own commit\'s classes: a branch that removes a class owns the rows that makes', async (t) => {
  const { dir, git, write } = classRepo(t, `Rule.\n${ownMarker('kept')}\n`);
  write({});
  git('add', '.');
  git('commit', '-q', '-m', 'remove the class');
  const { decisions, problems, removed, settled } = JSON.parse((await run(['decisions', 'list', '--added-since', 'main', '--json'], dir, { ...process.env, PATH: noGh(t) })).stdout);
  assert.deepEqual(problems.map(({ line, inherited }) => [line, inherited]), [[2, undefined], [3, undefined]], 'unmarked, so the pull request names them');
  assert.match(problems[0].problem, /class "pricing-page" is no class of decisions\.json/u);
  assert.deepEqual([decisions, removed, settled], [[], [], []], 'it lost its class, and it is still there');

  // An uncommitted edit changes neither end.
  const held = classRepo(t, `Rule.\n${ownMarker('kept')}\n`);
  held.write({});
  const out = JSON.parse((await run(['decisions', 'list', '--added-since', 'main', '--json'], held.dir, { ...process.env, PATH: noGh(t) })).stdout);
  assert.deepEqual(out.problems, []);
});

test('an unattended run parks on a base with no config.json, one that does not parse, or another version; {version:1} takes the default', async (t) => {
  const commitConfig = (text) => {
    const { dir, git, write } = initDecisionsRepo(t);
    writeFileSync(path.join(dir, '.aidrian/config.json'), text);
    git('add', '.');
    git('commit', '-q', '-m', 'base config');
    write({});
    return dir;
  };
  const answer = async (dir) => {
    const { rule, unattended } = await resolveCopy(dir);
    return [rule, unattended];
  };
  const missing = decisionsRepo(t, {});
  missing.git('rm', '-q', '--cached', '.aidrian/config.json');
  missing.git('commit', '-q', '-m', 'no config');
  assert.deepEqual(await answer(missing.dir), ['mode', 'park'], 'missing');
  assert.deepEqual(await answer(commitConfig('{ not json')), ['mode', 'park'], 'does not parse');
  assert.deepEqual(await answer(commitConfig(JSON.stringify({ version: 99 }))), ['mode', 'park'], 'another version');
  assert.deepEqual(await answer(commitConfig(JSON.stringify({ version: 1 }))), ['mode', 'safe-default'], 'no decisions key takes the defaults');
});

test('list --added-since with a class in neither list at the merge base: adding the class settles it, and deleting the marker removes it', async (t) => {
  const list = async (dir) => JSON.parse((await run(['decisions', 'list', '--added-since', 'main', '--json'], dir, { ...process.env, PATH: noGh(t) })).stdout);
  const text = `Rule.\n${ownMarker('old-class')}\n`;

  const adds = classRepo(t, text, {});
  assert.equal((await list(adds.dir)).problems[0].inherited, true, 'the merge base has the same problem on the same line');
  adds.write({ classes: { 'pricing-page': 'the words of the pricing page' } });
  adds.git('add', '.');
  adds.git('commit', '-q', '-m', 'add the class');
  assert.deepEqual(await list(adds.dir), { decisions: [], settled: [], removed: [], problems: [], pullRequest: null, queue: 'pr-body' }, 'the marker is on record at both ends, so it is not new');

  const deletes = classRepo(t, text, {});
  writeFileSync(path.join(deletes.dir, 'docs/a.md'), 'Rule.\n');
  deletes.git('add', '.');
  deletes.git('commit', '-q', '-m', 'delete the marker');
  assert.deepEqual(await list(deletes.dir), { decisions: [], settled: [], removed: [{ id: 'old-class', status: 'unconfirmed', doc: 'docs/a.md' }], problems: [], pullRequest: null, queue: 'pr-body' });
});

// A repository whose base commit holds `config` as config.json.
function baseConfig(t, config) {
  const { dir, git, write } = initDecisionsRepo(t);
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify(config));
  git('add', '.');
  git('commit', '-q', '-m', 'base config');
  return { dir, git, write };
}
const resolveFourth = async (dir, answers = 'no,no,no,yes') => JSON.parse((await run(['decisions', 'resolve', '--domain', 'ux', '--class', 'copy', '--reversible', answers], dir)).stdout);
const ALLOW = { autoMerge: { allow: true } };

test('a feature branch that commits github.autoMerge.allow off a base without it still asks on a yes to the fourth question', async (t) => {
  const { dir, git } = baseConfig(t, { version: 1, decisions: OPTED });
  git('switch', '-q', '-c', 'feature');
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, decisions: OPTED, github: ALLOW }));
  git('add', '.');
  git('commit', '-q', '-m', 'allow auto-merge on the branch');
  const out = await resolveFourth(dir);
  assert.deepEqual([out.authority, out.rule, out.base], ['ask', 'reversibility', git('rev-parse', 'main')]);
});

test('a machine\'s github.autoMerge switch does not change the answer on an allowing base', async (t) => {
  const { dir } = baseConfig(t, { version: 1, decisions: OPTED, github: ALLOW });
  const answer = async () => {
    const { authority, rule, reason } = await resolveFourth(dir);
    return [authority, rule, reason];
  };
  const unset = await answer();
  assert.deepEqual(unset.slice(0, 2), ['decide', 'mode']);
  for (const enabled of [true, false]) {
    writeFileSync(path.join(dir, '.aidrian.local.json'), JSON.stringify({ github: { autoMerge: { enabled } } }));
    assert.deepEqual(await answer(), unset, `enabled ${enabled}`);
  }
});

test('resolve reads github.autoMerge.allow from the base commit, and prints why a yes on the fourth question did not ask', async (t) => {
  const { dir } = baseConfig(t, { version: 1, decisions: OPTED, github: ALLOW });
  const out = await resolveFourth(dir);
  assert.deepEqual([out.authority, out.rule, out.unattended], ['decide', 'mode', null]);
  assert.match(out.reason, /reachesUsersUnreviewed is yes, which github\.autoMerge\.allow accepts at the base branch/u);
  assert.equal((await resolveFourth(dir, 'yes,no,no,no')).rule, 'reversibility', 'a yes on another question asks');
  assert.equal((await resolveFourth(dir, 'no,no,yes,yes')).rule, 'reversibility');
  assert.equal((await resolveFourth(dir, 'no,no,no')).rule, 'reversibility', 'the question left out is no yes');

  const working = baseConfig(t, { version: 1, decisions: OPTED });
  writeFileSync(path.join(working.dir, '.aidrian/config.json'), JSON.stringify({ version: 1, decisions: OPTED, github: ALLOW }));
  assert.deepEqual(pick(await resolveFourth(working.dir)).slice(0, 2), ['ask', 'reversibility'], 'a working-copy allow counts for nothing');

  const asked = baseConfig(t, { version: 1, github: ALLOW });
  assert.equal((await resolveFourth(asked.dir)).rule, 'reversibility', 'allowed, with the mode at ask');
  const bad = baseConfig(t, { version: 1, decisions: { ...OPTED, escalate: ['no-such-class'] }, github: ALLOW });
  writeFileSync(path.join(bad.dir, '.aidrian/config.json'), JSON.stringify({ version: 1 }));
  assert.equal((await resolveFourth(bad.dir)).rule, 'reversibility', 'no readable block keeps asking');
  const noGit = decisionDocs(t, { 'a.md': 'Rule.\n' });
  writeFileSync(path.join(noGit, '.aidrian/config.json'), JSON.stringify({ version: 1, decisions: OPTED, github: ALLOW }));
  assert.deepEqual(pick(await resolveFourth(noGit)).slice(0, 2), ['ask', 'reversibility'], 'with no git there is no base to accept it');
  const lost = baseConfig(t, { version: 1, decisions: OPTED, github: ALLOW });
  const stalled = fake(t, 'case "$*" in *rev-parse*) exit 128;; esac');
  const noBase = JSON.parse((await run(['decisions', 'resolve', '--domain', 'ux', '--class', 'copy', '--reversible', 'no,no,no,yes'], lost.dir, stalled)).stdout);
  assert.deepEqual([noBase.authority, noBase.rule], ['ask', 'no-base'], 'no base keeps asking');
});

test('resolve prints a null secondLook with the rule no-base, whichever read failed', async (t) => {
  const { dir } = decisionRepo(t, { 'a.md': 'Rule.\n' });
  const noGrep = fake(t, 'case " $* " in *" grep "*) exit 3;; esac');
  const pendingFailed = JSON.parse((await run(['decisions', 'resolve', '--domain', 'ux', '--class', 'copy', '--reversible', 'no,no,no,no'], dir, noGrep)).stdout);
  assert.deepEqual([pendingFailed.rule, pendingFailed.secondLook], ['no-base', null], 'the config was read, and the unreviewed decisions were not');
  assert.ok(pendingFailed.base, 'the commit it read is still named');
  const noRevParse = fake(t, 'case "$*" in *rev-parse*) exit 128;; esac');
  const baseFailed = JSON.parse((await run(['decisions', 'resolve', '--domain', 'ux', '--class', 'copy', '--reversible', 'no,no,no,no'], dir, noRevParse)).stdout);
  assert.deepEqual([baseFailed.rule, baseFailed.secondLook], ['no-base', null]);
  assert.match(readFileSync(path.join(ROOT, 'docs/config.md'), 'utf8'), /it is `null` with the rule `no-base`\./u);
});

test('decisions resolve prints the same fields in the same order, now that quorum route shares its lookup', async (t) => {
  const { dir } = decisionsRepo(t, { maxMode: 'decide-reversible', mode: 'decide-reversible' });
  const out = await resolveCopy(dir);
  assert.deepEqual(Object.keys(out), ['authority', 'rule', 'reason', 'unattended', 'secondLook', 'base']);
  assert.deepEqual([out.authority, out.rule, out.unattended], ['decide', 'mode', null]);
});

test('quorum route logs resolve\'s row, with resolve\'s key, so the report counts the question once whichever command asked', async (t) => {
  const env = logEnv(t);
  const { dir } = decisionsRepo(t, OPTED);
  assert.equal((await resolveRow(dir, env)).status, 0);
  const asked = ['quorum', 'route', '--domain', 'ux', '--class', 'copy', '--reversible', 'no,no,no,no', '--hard', 'no,yes,no,no,no'];
  assert.equal((await run(asked, dir, env)).status, 0);
  const ledger = path.join(dir, '.git', 'ledger.json');
  const ruled = { mode: 'product', status: 'complete', ruling: { decision: 'rule', winner: 'A', class: 'copy', reversible: 'no,no,no,no', docs: [], domain: 'ux' }, outcome: { conditions: [], flips_if: [], disputes: [] }, human_answer: null };
  writeFileSync(ledger, JSON.stringify(ruled));
  assert.equal((await run(['quorum', 'route', '--ledger', ledger, '--domain', 'ux'], dir, env)).status, 0);
  const rows = await decisionRows(dir, env);
  assert.equal(rows.length, 3);
  for (const row of rows) assert.deepEqual([row.event, row.rule, row.domain, row.class, row.key], ['decision_made', 'mode', 'ux', 'copy', rows[0].key]);

  assert.equal((await run(['quorum', 'route', '--domain', 'ux', '--class', 'money', '--reversible', 'no,no,no,no'], dir, env)).status, 0);
  const asks = (await decisionRows(dir, env)).at(-1);
  assert.deepEqual([asks.event, asks.rule, asks.class], ['decision_escalated', 'floor-class', 'money'], 'an ask logs too');

  writeFileSync(ledger, JSON.stringify({ ...ruled, ruling: { decision: 'rule', winner: 'A' } }));
  assert.equal((await run(['quorum', 'route', '--ledger', ledger, '--domain', 'ux'], dir, env)).status, 0);
  assert.equal((await decisionRows(dir, env)).length, 4, 'a ledger that asks no question logs nothing');

  writeFileSync(ledger, JSON.stringify({ ...ruled, ruling: { ...ruled.ruling, domain: 'product' } }));
  assert.equal((await run(['quorum', 'route', '--ledger', ledger, '--domain', 'ux'], dir, env)).status, 0);
  assert.equal((await decisionRows(dir, env)).length, 4, 'a ruling outside the domain named logs no row under that domain');
  assert.equal((await run(['quorum', 'route', '--ledger', ledger, '--domain', 'architecture'], dir, env)).status, 0);
  assert.equal((await decisionRows(dir, env)).length, 4, 'nor under a domain no quorum routes');
});

test('check warns about quorum.product settings that have no effect, and stays quiet about those that do', async (t) => {
  const { dir } = decisionsRepo(t, {});
  writeFileSync(path.join(dir, '.gitignore'), '.aidrian.local.json\n.worktrees/\n');
  const check = async (config) => {
    writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, ...config }));
    const out = await run(['check'], dir);
    assert.equal(out.status, 0, out.stderr);
    return out.stderr;
  };
  const OPEN = { maxMode: 'decide-reversible', mode: 'decide-reversible' };
  const NEVER = /^warning: quorum\.product\.approval: "review-later" can never apply while the product and ux domains both resolve to "ask"/mu;
  const APPROVAL = /^warning: quorum\.product\.approval is set, but quorum\.product\.autoStart is off, so it has no effect/mu;
  const RUNS = /^warning: quorum\.product\.maxAutoRuns is set, but quorum\.product\.autoStart is off, so it has no effect/mu;
  const product = (settings, decisions) => ({ quorum: { product: settings }, ...(decisions ? { decisions } : {}) });

  assert.doesNotMatch(await check({}), /quorum\.product/u, 'nothing set');
  assert.doesNotMatch(await check(product({ autoStart: false })), /quorum\.product/u, 'off, said out loud');
  assert.doesNotMatch(await check(product({ autoStart: true, approval: 'first', maxAutoRuns: 3 })), /quorum\.product/u, 'on, with both set');
  assert.doesNotMatch(await check(product({ autoStart: true, approval: 'review-later' }, OPEN)), /quorum\.product/u, 'review later that can apply');

  assert.match(await check(product({ autoStart: true, approval: 'review-later' })), NEVER, 'the default ask');
  assert.match(await check(product({ autoStart: true, approval: 'review-later' }, { maxMode: 'ask', mode: 'decide-reversible' })), NEVER, 'held down by maxMode');
  assert.match(await check(product({ autoStart: true, approval: 'review-later' }, { ...OPEN, domains: { product: 'ask', ux: 'ask' } })), NEVER, 'both routed domains ask');
  assert.doesNotMatch(await check(product({ autoStart: true, approval: 'review-later' }, { ...OPEN, domains: { product: 'ask' } })), NEVER, 'the product domain alone asks, and ux can still continue');
  assert.doesNotMatch(await check(product({ autoStart: true, approval: 'review-later' }, { maxMode: 'decide-reversible', domains: { ux: 'decide-reversible' } })), NEVER, 'a ux-only setup');
  assert.doesNotMatch(await check(product({ autoStart: true, approval: 'review-later' }, { ...OPEN, domains: { ux: 'ask' } })), NEVER, 'the ux domain alone asks');
  assert.doesNotMatch(await check(product({ autoStart: true, approval: 'review-later' }, { maxMode: 'decide-reversible', domains: { product: 'decide-reversible' } })), NEVER, 'the product domain alone decides');
  assert.doesNotMatch(await check(product({ autoStart: true, approval: 'first' })), NEVER, 'first never needs decide');

  const set = await check(product({ autoStart: false, approval: 'first' }));
  assert.match(set, APPROVAL, 'a value equal to the default is still set');
  assert.doesNotMatch(set, RUNS);
  const both = await check(product({ approval: 'review-later', maxAutoRuns: 5 }, OPEN));
  assert.match(both, APPROVAL, 'autoStart left out is off');
  assert.match(both, RUNS);
  assert.doesNotMatch(both, NEVER);
  assert.match(await check(product({ maxAutoRuns: 3 })), RUNS, 'a value equal to the default is still set');
});

// A project on `main` with an origin, whose committed state.dir is a folder of its own, and a run `launch` started in it
// as the attended driver would, unless `start` is false.
function projectRun(t, issues, { start = true } = {}) {
  const [dir, home, state] = ['aidrian-cli-run-', 'aidrian-cli-home-', 'aidrian-cli-state-'].map((prefix) => realpathSync(mkdtempSync(path.join(tmpdir(), prefix))));
  t.after(() => [dir, home, state].forEach((each) => rmSync(each, { recursive: true, force: true })));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', '-C', dir, ...args], { stdio: 'pipe' });
  mkdirSync(path.join(dir, '.aidrian'));
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: state }, projectRun: { maxParallel: 2 } }));
  writeFileSync(path.join(dir, '.gitignore'), '*.json.input\n');
  git('init', '-q', '-b', 'main');
  git('remote', 'add', 'origin', 'git@github.com:acme/widgets.git');
  git('add', '.');
  git('commit', '-q', '-m', 'config');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  const file = path.join(dir, 'snapshot.json.input');
  writeFileSync(file, JSON.stringify({ issues }));
  if (start) {
    const project = findProject(dir);
    const { config } = loadConfig(project);
    const started = initRun({ project, config, run: 'launch', file, session: 'abcd1234-0000-4000-8000-00000000cc01', home });
    assert.equal(started.exitCode, 0, started.err.join('\n'));
  }
  return { dir, state };
}

const runIssue = (key, more = {}) => ({ key, branch: `feat/${key.toLowerCase()}`, status: 'unstarted', ...more });

test('project is a command with its forms, and init refuses a session the host names no id for', async (t) => {
  const lines = (await run(['--help'])).stdout.split('\n');
  assert.ok(lines.includes('  aidrian project init RUN --file PATH [--check] [--project DIR]'));
  assert.ok(lines.includes('  aidrian project next RUN [--json] [--project DIR]'));
  assert.ok(lines.includes('  aidrian project summary RUN [--project DIR]'));
  assert.ok(lines.includes('  aidrian project start RUN ISSUE [--project DIR]'));
  assert.ok(lines.includes('  aidrian project wait RUN [--max-wait SECONDS] [--project DIR]'));
  assert.ok(lines.includes('  aidrian project result RUN ISSUE --file PATH [--uncommitted] [--project DIR]'));
  assert.ok(lines.includes('  aidrian project handoff RUN BRIEF [--project DIR]'));
  assert.ok(lines.includes('  aidrian project resume RUN [--custody] [--project DIR]'));
  assert.ok(lines.includes('  aidrian project end RUN [--project DIR]'));
  assert.ok(lines.includes('  aidrian project release-mark RUN'));
  assert.ok(lines.includes('  aidrian project report RUN [--json] [--project DIR]'));
  assert.ok(lines.includes('  aidrian project recorded RUN ISSUE [--project DIR]'));
  assert.ok(lines.includes('  aidrian project preflight [RUN] [--project DIR]'));
  assert.ok(lines.includes('  aidrian project stop-action RUN ISSUE [--catch-up] [--project DIR]'));
  assert.ok(lines.includes('  aidrian project confine RUN ISSUE'));
  assert.ok(lines.includes('  aidrian project decision ISSUE --heading TEXT [--record] [--project DIR]'));
  assert.ok(lines.includes('  aidrian project decision ISSUE --forget [--project DIR]'));
  const { dir } = projectRun(t, [runIssue('ENG-1')]);
  writeFileSync(path.join(dir, 'other.json.input'), JSON.stringify({ issues: [runIssue('ENG-2')] }));
  const init = await run(['project', 'init', 'second', '--file', 'other.json.input'], dir);
  assert.deepEqual([init.status, init.stdout, init.stderr], [1, '', 'aidrian project init: this host tells the command no session id, so the run cannot record its driver; run init from the attended main session\n']);
  for (const [args, problem] of [[['project'], 'project takes init, next, summary, start, wait, result, handoff, resume, end, release-mark, report, recorded, preflight, stop-action, confine, or decision'], [['project', 'begin', 'launch'], 'project takes init, next, summary, start, wait, result, handoff, resume, end, release-mark, report, recorded, preflight, stop-action, confine, or decision, not "begin"'], [['project', 'stop-action', 'launch'], 'project stop-action takes a run id and an issue key'], [['project', 'next'], 'project next takes one run id'], [['project', 'start', 'launch'], 'project start takes a run id and an issue key'], [['project', 'init', 'launch'], 'project init needs --file'], [['project', 'result', 'launch', 'ENG-1'], 'project result needs --file'], [['project', 'preflight', 'launch', 'extra'], 'project preflight takes at most one run id'], [['project', 'recorded', 'launch'], 'project recorded takes a run id and an issue key']]) {
    const misuse = await run(args, dir);
    assert.equal(misuse.status, 1, args.join(' '));
    assert.match(misuse.stderr, /^usage: aidrian project init RUN --file PATH \[--check\] \[--project DIR\]\n/u);
    assert.ok(misuse.stderr.endsWith(`\n${problem}\n`), misuse.stderr);
  }
  const missing = await run(['project', 'next', 'nope'], dir);
  assert.deepEqual([missing.status, missing.stdout], [1, '']);
  assert.match(missing.stderr, /^aidrian project next: no run nope in \/\S+\/runs\n$/u);
});

// `aidrian project` in this process, with the host's session variable set and a home folder of the test's own: a spawned
// command reads the unattended marks in the real user's home, which no variable moves.
const cliHome = (t) => {
  const home = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-cli-home-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
};
const projectIn = (t, dir, args, session = 'abcd1234-0000-4000-8000-00000000dd01', home = cliHome(t)) =>
  projectCommand(args, { cwd: dir, env: { ...process.env, CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: session }, home });

test('project init reads the unattended marks in the home it is given: a fresh pending mark there refuses the run', (t) => {
  const { dir, state } = projectRun(t, [runIssue('ENG-1')], { start: false });
  const home = cliHome(t);
  const session = 'abcd1234-0000-4000-8000-00000000dd03';
  // Another session's gate is starting a background session: its pending mark holds every session but its own.
  const pending = markPending('abcd1234-0000-4000-8000-00000000ee01', { cwd: dir, root: dir, env: { ...process.env, XDG_STATE_HOME: path.join(home, '.local/state') } });
  assert.equal(path.dirname(pending), path.join(home, '.local/state', 'aidrian', 'unattended'));
  const refused = projectIn(t, dir, ['init', 'launch', '--file', 'snapshot.json.input'], session, home);
  assert.equal(refused.exitCode, 1);
  assert.match(refused.err[0], /^aidrian project init: another session's handoff gate is starting a background session/u);
  assert.ok(!existsSync(runFolder(state, 'launch')));
  rmSync(pending);
  assert.equal(projectIn(t, dir, ['init', 'launch', '--file', 'snapshot.json.input'], session, home).exitCode, 0);
});

test('project init starts a run for a session the host names, and records that session as the driver', async (t) => {
  const { dir, state } = projectRun(t, [runIssue('ENG-1'), runIssue('ENG-2', { blockedBy: ['ENG-1'] })], { start: false });
  const session = 'abcd1234-0000-4000-8000-00000000dd01';
  const init = projectIn(t, dir, ['init', 'launch', '--file', 'snapshot.json.input'], session);
  // The snapshot names no `teams`, so init says the closing-word check sees only the run's own teams.
  const teams = 'teams: the snapshot names no "teams", so keys of teams outside the run will not be seen by the closing-word check; give every team key of the tracker workspace in "teams"';
  assert.deepEqual(init, { exitCode: 0, out: ['run: launch', 'issues: 2', 'repository: github.com/acme/widgets', teams, `folder: ${runFolder(state, 'launch')}`], err: [] });
  const [first] = readFileSync(path.join(runFolder(state, 'launch'), 'ledger.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual([first.event, first.session], ['init', session]);
  // As a process, so the project command stays tested through bin/aidrian's own entry, as the driver session runs it.
  assert.equal(runProcess(['project', 'next', 'launch'], dir).stdout.split('\n')[0], 'next ENG-1 feat/eng-1');
  // A project below the repository's top: its attempts' clones could not be made, so init and init --check refuse it.
  const nested = path.join(dir, 'apps', 'web');
  mkdirSync(path.join(nested, '.aidrian'), { recursive: true });
  const nestedState = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-cli-state-')));
  t.after(() => rmSync(nestedState, { recursive: true, force: true }));
  writeFileSync(path.join(nested, '.aidrian/config.json'), JSON.stringify({ version: 1, state: { dir: nestedState }, projectRun: { maxParallel: 2 } }));
  // Committed and on the base branch, with a state folder of its own, so no other check of init refuses it.
  execFileSync('git', ['-C', dir, 'add', 'apps'], { stdio: 'pipe' });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', '-C', dir, 'commit', '-q', '-m', 'nested'], { stdio: 'pipe' });
  execFileSync('git', ['-C', dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD'], { stdio: 'pipe' });
  const line = `aidrian project init: the project at ${nested} lies below its repository's top, ${dir}, and a project run starts each issue in a clone of that top, so it runs only a project there: run init from a project at ${dir}`;
  for (const check of [[], ['--check']]) {
    assert.deepEqual(projectIn(t, nested, ['init', 'nested', '--file', path.join(dir, 'snapshot.json.input'), ...check], session), { exitCode: 1, out: [], err: [line] }, check.join(' '));
  }
  assert.ok(!existsSync(runFolder(nestedState, 'nested')));
  // A folder name the trimmed roots read could misread, one that starts or ends with whitespace or holds a newline, in
  // the root, the top, or the main checkout, refuses before any git read; the same name without it is the top.
  const unread = () => assert.fail('a refused name needs no read');
  const named = (folder) => `aidrian project init: the project's folder ${JSON.stringify(folder)} has a folder name that starts or ends with whitespace or holds a newline, which a project run does not support: rename or move that folder, then run init again`;
  assert.equal(`aidrian project init: ${belowTopProblem({ root: '/w/topic ', top: '/w/topic', checkouts: ['/w/topic ', '/src/topic '] }, unread)}`, named('/w/topic '));
  assert.equal(belowTopProblem({ root: '/w/topic', top: '/w/topic', checkouts: ['/w/topic', '/src/repo'] }, () => assert.fail('the top it found needs no read')), null);
  for (const [root, top, main] of [['/w/ topic/web', null, '/src/repo/web'], ['/w/a\nb/web', null, '/src/repo/web'], ['/w/topic', '/w/topic', '/src/repo\t']]) {
    assert.equal(`aidrian project init: ${belowTopProblem({ root, top, checkouts: [root, main] }, unread)}`, named(root === '/w/topic' ? main : root), JSON.stringify(root));
  }
  // No top: git's roots read gave no answer it could parse, as for a newline in the main checkout's path, so its main
  // checkout is unknown, and init refuses before any read.
  assert.equal(`aidrian project init: ${belowTopProblem({ root: '/w/topic', top: null, checkouts: ['/w/topic'] }, unread)}`,
    'aidrian project init: git\'s repository folders for the project at /w/topic could not be read, so its main checkout is unknown; a project run needs a project in a git checkout, with no folder name on its path, or its main checkout\'s, that starts or ends with whitespace or holds a newline');
  // git's prefix decides any other root with a top, read whole: an empty prefix is the top, any other below it, and an
  // answer with no final newline, or a failed read, refuses.
  const asked = [];
  const answer = (said) => (cwd) => {
    asked.push(cwd);
    return said;
  };
  assert.equal(belowTopProblem({ root: dir, top: dir }, () => assert.fail('the top it found needs no read')), null);
  assert.equal(belowTopProblem({ root: '/r/repo', top: '/r/linked' }, answer({ status: 0, stdout: '\n' })), null);
  assert.deepEqual(asked, ['/r/repo'], 'the root itself is asked');
  assert.equal(belowTopProblem({ root: '/r/top/apps/web', top: '/r/top' }, answer({ status: 0, stdout: 'apps/web/\n' })),
    'the project at /r/top/apps/web lies below its repository\'s top, /r/top, and a project run starts each issue in a clone of that top, so it runs only a project there: run init from a project at /r/top');
  assert.match(belowTopProblem({ root: '/r/repo', top: '/r/linked' }, answer({ status: 0, stdout: 'apps/web/' })), /^git cannot tell whether the project at \/r\/repo lies at its repository's top \(rev-parse --show-prefix: no terminated line\)/u);
  assert.match(belowTopProblem({ root: '/r/repo', top: '/r/linked' }, answer({ status: 128, stdout: '', stderr: 'fatal: not a git repository\n' })), /\(rev-parse --show-prefix: fatal: not a git repository\)/u);
});

test('project init takes --project only for the project of the current folder\'s main checkout', (t) => {
  const one = projectRun(t, [runIssue('ENG-1')], { start: false });
  const other = projectRun(t, [runIssue('ENG-1')], { start: false });
  const refused = projectIn(t, one.dir, ['init', 'launch', '--file', path.join(other.dir, 'snapshot.json.input'), '--project', other.dir]);
  assert.deepEqual(refused, { exitCode: 1, out: [], err: ['aidrian project init: --project names a project outside the main checkout of the current folder; run init from that project'] });
  assert.ok(!existsSync(runFolder(other.state, 'launch')));
  const own = projectIn(t, one.dir, ['init', 'launch', '--file', 'snapshot.json.input', '--project', '.']);
  assert.deepEqual([own.exitCode, own.err], [0, []]);
});

test('project next and summary refuse a run folder that fails its checks after the run exists, and write no summary', (t) => {
  const { dir, state } = projectRun(t, [runIssue('ENG-1')]);
  assert.equal(projectIn(t, dir, ['next', 'launch']).exitCode, 0);
  chmodSync(state, 0o777);
  try {
    for (const action of ['next', 'summary']) {
      const result = projectIn(t, dir, [action, 'launch']);
      assert.deepEqual([result.exitCode, result.out], [1, []], action);
      assert.deepEqual(result.err, [`aidrian project ${action}: the folder ${state} is writable by every user, so no project run is kept there`]);
    }
  } finally {
    chmodSync(state, 0o700);
  }
  assert.ok(!existsSync(path.join(runFolder(state, 'launch'), 'summary.md')));
});

test('project next prints the issues to start by blockers, then priority, then key, and done when nothing may start or runs', async (t) => {
  const { dir, state } = projectRun(t, [
    runIssue('ENG-3', { priority: 2 }),
    runIssue('ENG-1', { priority: 4 }),
    runIssue('ENG-2', { priority: 1, blockedBy: ['ENG-1'] }),
    runIssue('ENG-4', { blockedBy: ['ENG-5'] }),
    runIssue('ENG-5', { blockedBy: ['ENG-4'] }),
  ]);
  const next = () => run(['project', 'next', 'launch'], dir);
  assert.deepEqual([(await next()).status, (await next()).stderr], [0, '']);
  // The working copy's projectRun.maxParallel of 2 is not read: one issue at a time until the base branch's is.
  assert.equal((await next()).stdout, 'next ENG-3 feat/eng-3\nblocked ENG-2 waiting ENG-1\nblocked ENG-4 cycle ENG-4,ENG-5\nblocked ENG-5 cycle ENG-4,ENG-5\n');
  recordIssue(state, 'launch', { key: 'ENG-3', state: 'running' });
  assert.equal((await next()).stdout.split('\n')[0], 'wait 1 running');
  recordIssue(state, 'launch', { key: 'ENG-3', state: 'done' });
  assert.equal((await next()).stdout.split('\n')[0], 'next ENG-1 feat/eng-1');
  recordIssue(state, 'launch', { key: 'ENG-1', state: 'running' });
  recordIssue(state, 'launch', { key: 'ENG-1', state: 'parked', decision: 'scope' });
  assert.equal((await next()).stdout, 'done\nblocked ENG-4 cycle ENG-4,ENG-5\nblocked ENG-5 cycle ENG-4,ENG-5\nskipped ENG-2 blocked_by ENG-1\n');
  const json = JSON.parse((await run(['project', 'next', 'launch', '--json'], dir)).stdout);
  assert.deepEqual([json.verdict, json.skipped, json.parked], ['done', [{ key: 'ENG-2', skipped_blocked_by: ['ENG-1'] }], [{ key: 'ENG-1', decision: 'scope' }]]);

  const summary = await run(['project', 'summary', 'launch'], dir);
  assert.deepEqual([summary.status, summary.stderr], [0, '']);
  assert.equal(readFileSync(path.join(runFolder(state, 'launch'), 'summary.md'), 'utf8'), summary.stdout);
  assert.match(summary.stdout, /## Parked decisions\n\n- ENG-1: decision `scope`\n\n## Skipped\n\n- ENG-2: blocked by ENG-1\n/u);
});
