// `aidrian test run -- <command>` (lib/test-run.mjs, docs/hooks.md#check-runs): it runs one test command, records how it
// ended for the session, and is a wrapper no rule is lost behind.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import test, { after } from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';

import { gateDenial } from '../plugins/aidrian/lib/agent-gates.mjs';
import { checkRows, claimFacts, claimProblem, statedTrees, testRuns, treelessRun, unsupportedClaims, workingTree } from '../plugins/aidrian/lib/check-runs.mjs';
import { DETECT_VARS, IDENTITY_VARS } from '../plugins/aidrian/lib/hosts/index.mjs';
import { check as prBody } from '../plugins/aidrian/lib/rules/github/pr-body.mjs';
import { runTest, runToEnd } from '../plugins/aidrian/lib/test-run.mjs';
import { lexCommand, readInvocation } from '../plugins/aidrian/lib/shell-lex.mjs';
import { cliCall } from './cli-call.mjs';
import { hookCall } from './hook-call.mjs';

const PLUGIN = path.resolve(import.meta.dirname, '../plugins/aidrian');
const ROOT = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-test-run-')));
after(() => rmSync(ROOT, { recursive: true, force: true }));
const STATE = path.join(ROOT, 'state');
process.env.XDG_STATE_HOME = STATE;
const PASSED = 'ℹ pass 7\nℹ fail 0\n';
const claude = (session) => ({ ...process.env, CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: session });

// One project, in the main checkout of a repository whose guard and push-first rule are on, with one commit, ten minutes
// old, that its remote copy lacks.
const PROJECT = path.join(ROOT, 'project');
mkdirSync(path.join(PROJECT, '.aidrian'), { recursive: true });
mkdirSync(path.join(PROJECT, 'src'));
writeFileSync(path.join(PROJECT, '.aidrian/config.json'), JSON.stringify({
  version: 1, git: { mainCheckout: { guard: true } }, testing: { fullSuite: ['npm run check'], pushFirstMinutes: 5 },
}));
writeFileSync(path.join(PROJECT, 'src/app.js'), 'x\n');
writeFileSync(path.join(PROJECT, 'passes.test.mjs'), "import test from 'node:test';\ntest('a', () => {});\ntest('b', () => {});\n");
const old = new Date(Date.now() - 600_000).toISOString();
for (const args of [['init', '-q', '-b', 'main'], ['add', '-A'], ['commit', '-q', '-m', 'first'], ['update-ref', 'refs/remotes/origin/main', 'HEAD'], ['commit', '-q', '--allow-empty', '-m', 'second']]) {
  // process-proof: push-first and the pull request body rule read this branch, its remote copy, and its commits from git.
  execFileSync('git', args, { cwd: PROJECT, env: { ...process.env, GIT_COMMITTER_DATE: old, GIT_AUTHOR_DATE: old } });
}

// The rows on record for `session`, from whichever project's folder holds them.
const recorded = (session) => readdirSync(path.join(STATE, 'aidrian/projects')).flatMap((id) => {
  try {
    const file = path.join(STATE, 'aidrian/projects', id, 'sessions', session, 'checks.jsonl');
    return readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  } catch {
    return [];
  }
});

// A stream that keeps what it is given.
function sink() {
  const chunks = [];
  const stream = new Writable({ write: (chunk, _, done) => { chunks.push(chunk); done(); } });
  return Object.assign(stream, { text: () => Buffer.concat(chunks).toString('utf8') });
}

// A stand-in for spawn, which keeps no environment but the one variable a test asks for: a failed assertion prints what it
// compares, and the machine's own environment holds credentials. Its child prints `stdout` and `stderr` and then ends as
// `status`, `signal`, or `error` say.
function child({ stdout = '', stderr = '', status = 0, signal = null, error = null, stays = false, during = () => {} } = {}) {
  const calls = [];
  const spawn = (file, args, options) => {
    calls.push({ file, args, shell: options.shell, cwd: options.cwd, gitDir: options.env.GIT_DIR, filter: options.env.GIT_CONFIG_VALUE_1, ci: options.env.CI });
    const made = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
    setImmediate(async () => {
      if (error) {
        made.emit('error', error);
        return;
      }
      await during(made.stdout);
      made.stdout.write(stdout);
      made.stderr.write(stderr);
      made.emit('exit', status, signal);
      if (stays) return;
      made.stdout.end();
      made.stderr.end();
      setImmediate(() => made.emit('close', status, signal));
    });
    return made;
  };
  return { calls, spawn };
}

const TREE = { tree: 'a'.repeat(40), trackedTree: 'b'.repeat(40), untrackedCode: [] };
// `aidrian test run <args>` in `cwd` under `env`, with a child as `ends` says, and git read for real when `tree` is null:
// { status, stdout, stderr, calls }.
async function run(args, { session = 'none', env = claude(session), cwd = PROJECT, tree = () => TREE, execArgv = [], ...ends } = {}) {
  const { calls, spawn } = child(ends);
  const [out, err, from, held] = [sink(), sink(), process.cwd(), { ...process.env }];
  process.chdir(cwd);
  for (const name of Object.keys(process.env)) delete process.env[name];
  Object.assign(process.env, env);
  try {
    const status = await runTest(args, { spawn, execArgv, out, err, ...(tree ? { tree } : {}) });
    return { status, stdout: out.text(), stderr: err.text(), calls };
  } finally {
    for (const name of Object.keys(process.env)) delete process.env[name];
    Object.assign(process.env, held);
    process.chdir(from);
  }
}

test('a run that ends leaves the row the plain command would, passes its output through, and says so last', async () => {
  const ran = await run(['--', 'npm', 'run', 'check'], { session: 'pass', stdout: PASSED, stderr: 'a warning\n' });
  assert.deepEqual([ran.status, ran.stdout], [0, PASSED]);
  assert.equal(ran.stderr, `a warning\naidrian test run: exit 0, recorded as passed for session pass at tree ${'a'.repeat(12)}\n`);
  assert.deepEqual(ran.calls.map(({ file, args, shell, cwd }) => [file, args, shell, cwd]), [['npm', ['run', 'check'], false, PROJECT]]);
  const [row, ...more] = recorded('pass');
  const [plain] = checkRows({ command: 'npm run check', cwd: PROJECT, output: PASSED, exitZero: true, testing: { fullSuite: ['npm run check'] }, tree: () => TREE });
  assert.deepEqual([row, more], [{ ...plain, at: row.at }, []]);

  // A runner that leaves its last line open does not hide aidrian's.
  const open = await run(['--', 'npm', 'run', 'check'], { session: 'open-line', stdout: PASSED, stderr: 'progress 7/7' });
  assert.match(open.stderr, /^progress 7\/7\naidrian test run: exit 0, /u);

  // A word the shell would read stays one plain word, and is keyed as the quoted plain command is.
  const quoted = await run(['--', 'node', '--test', 'a b', '$HOME', "it's"], { session: 'quoted', stdout: PASSED });
  assert.deepEqual(quoted.calls[0].args, ['--test', 'a b', '$HOME', "it's"]);
  assert.equal(recorded('quoted')[0].command, "node --test a b $HOME it's");
});

test('no run but one that ended with exit 0 passes, and the status is the command\'s own', async () => {
  const cases = [
    ['nonzero', { status: 4, stdout: PASSED }, 4, /exit 4, recorded as unjudged /u, ['unjudged']],
    ['counted', { status: 1, stdout: 'ℹ pass 6\nℹ fail 1\n' }, 1, /exit 1, recorded as failed /u, ['failed']],
    ['hidden', { status: 0, stdout: 'ℹ pass 6\nℹ fail 1\n' }, 0, /exit 0, recorded as failed /u, ['failed']],
    ['killed', { status: null, signal: 'SIGKILL', stdout: PASSED }, 137, /exit 137, not recorded: SIGKILL ended it/u, []],
    ['missing', { error: Object.assign(new Error('x'), { code: 'ENOENT' }) }, 127, /exit 127, not recorded: it could not start \(ENOENT\)/u, []],
    ['refused', { error: Object.assign(new Error('x'), { code: 'EACCES' }) }, 126, /exit 126, not recorded: it could not start \(EACCES\)/u, []],
  ];
  for (const [session, ends, status, said, rows] of cases) {
    const ran = await run(['--', 'npm', 'test'], { session, ...ends });
    assert.equal(ran.status, status, session);
    assert.match(ran.stderr, said, session);
    assert.deepEqual(recorded(session).map((row) => row.status), rows, session);
  }
  const thrown = await runToEnd({ file: 'x', cwd: PROJECT, env: {}, keep: true }, { spawn: () => { throw Object.assign(new Error('x'), { code: 'E2BIG' }); } });
  assert.equal(thrown.error.code, 'E2BIG', 'a start node throws is a failed start too');
});

test('a run it cannot record says why, and keeps the command\'s status', async () => {
  const { CLAUDE_CODE_SESSION_ID: _, ...unnamed } = claude('x');
  const loose = path.join(ROOT, 'loose');
  mkdirSync(loose);
  const sealed = path.join(ROOT, 'sealed');
  writeFileSync(sealed, 'a file, below which no state folder can be made\n');
  for (const [options, said] of [
    [{ env: unnamed }, /not recorded: the host names no session to this shell\n$/u],
    [{ env: claude('../up') }, /not recorded: the host names no session to this shell\n$/u],
    [{ session: 'loose', cwd: loose }, /not recorded: this folder is in no project aidrian knows\n$/u],
    [{ env: { ...claude('sealed'), XDG_STATE_HOME: sealed } }, /not recorded: this shell cannot write the session's folder under .*, as in a sandbox, and it ran at tree [0-9a-f]{12}\n$/u],
    [{ session: 'broken', tree: () => { throw new Error('no temporary folder'); } }, /not recorded: no temporary folder\n$/u],
  ]) {
    const ran = await run(['--', 'npm', 'test'], { status: 3, stdout: PASSED, ...options });
    assert.deepEqual([ran.status, ran.calls.length], [3, 1], String(said));
    assert.match(ran.stderr, said);
  }
  assert.deepEqual(['loose', 'broken'].flatMap(recorded), []);
});

test('what is no single test command here is refused, and nothing runs', async () => {
  const refused = async (args, said, options) => {
    const ran = await run(args, { session: 'refused-words', ...options });
    assert.deepEqual([ran.status, ran.stdout, ran.calls], [2, '', []], args.join(' '));
    assert.match(ran.stderr, said, args.join(' '));
  };
  for (const args of [[], ['--'], ['npm', 'test'], ['--quiet', '--', 'npm', 'test'], ['-n', 'npm', 'test']]) await refused(args, /usage: aidrian test run -- <command>/u);
  for (const words of [['git', 'push'], ['npm', 'run', 'build'], ['FOO=1', 'npm', 'test'], ['sh', '-c', 'npm test'], ['cd', '/x'], ['if', 'npm', 'test'],
    ['noglob', 'npm', 'test'], ['command', '-v', 'npm', 'test'], ['flock', '-n', '-E', '0', '/l', 'npm', 'test'], ['aidrian', 'test', 'run', 'npm', 'test'], [...Array.from({ length: 9 }, () => ['aidrian', 'test', 'run', '--']).flat(), 'npm', 'test']]) {
    await refused(['--', ...words], /are not one test command/u);
  }
  for (const words of [['env', '-C', '/', 'npm', 'test'], ['sudo', '-D', 'src', 'npm', 'test'], ['aidrian', 'test', 'run', '--', 'env', '-C', '/', 'npm', 'test']]) await refused(['--', ...words], /moves to another folder/u);
  await refused(['--', 'npm', 'test'], /no option/u, { execArgv: ['--no-warnings'] });
  assert.deepEqual(recorded('refused-words'), []);
});

test('a run whose files changed under it, or that git could not read, supports no claim held to a tree, and says why', async () => {
  const claim = { clause: 'c', key: 'npm run check', counts: [7], commits: [] };
  // The real tree reader, with a file written while the command runs: git answers for the files as they are each time.
  const target = path.join(PROJECT, 'src/app.js');
  const moved = await run(['--', 'npm', 'run', 'check'], { session: 'moved', stdout: PASSED, tree: null, during: () => appendFileSync(target, 'y\n') });
  assert.match(moved.stderr, /recorded as passed for session moved at no tree, so it supports no pull request body: files changed while it ran\n$/u);
  const [row] = recorded('moved');
  assert.deepEqual([row.filesChanged, row.tree, row.trackedTree], [true, null, null]);
  assert.equal(unsupportedClaims([claim], [row], { tree: TREE.tree }).length, 1);
  const said = claimProblem([claim], [row], { where: 'the body', byTree: true });
  assert.match(said, /holds passed \(pass 7, fail 0\) while its files changed\. A run whose files changed while it ran is of no commit\. Run it again and leave the files alone until it ends\./u);
  assert.match(claimFacts(claim, [row], { tree: 't' }), /its files changed while it ran\. Run it again and leave the files alone/u);
  // With the files left as they are, the same reader ties the run to them.
  const still = await run(['--', 'npm', 'run', 'check'], { session: 'still', stdout: PASSED, tree: null });
  assert.match(still.stderr, /at tree [0-9a-f]{12}\n$/u);
  writeFileSync(target, 'x\n');

  let reads = 0;
  const half = await run(['--', 'npm', 'test'], { session: 'half', stdout: PASSED, tree: () => (reads++ ? TREE : { tree: null, trackedTree: null, untrackedCode: [] }) });
  assert.match(half.stderr, /at no tree, .*: git could not read the files\n$/u);
  assert.deepEqual(recorded('half').map((each) => [each.tree, each.filesChanged]), [[null, undefined]]);
});

test('variables that point git elsewhere reach the command and never the tree the row names', async () => {
  const other = path.join(ROOT, 'elsewhere');
  mkdirSync(other);
  const env = { ...claude('moved-git'), GIT_DIR: path.join(PROJECT, '.git'), GIT_WORK_TREE: other, GIT_INDEX_FILE: path.join(other, 'index') };
  const ran = await run(['--', 'npm', 'run', 'check'], { env, stdout: PASSED, tree: null });
  assert.equal(ran.calls[0].gitDir, env.GIT_DIR);
  // process-proof: git, asked in the project's own folder with none of those variables, names the tree the row must hold.
  const head = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { cwd: PROJECT, encoding: 'utf8' }).trim();
  assert.deepEqual(recorded('moved-git').map((row) => row.tree), [head]);

  // A clean filter the environment gives git, which would make a changed file read as the committed one.
  const [target, attributes] = [path.join(PROJECT, 'src/app.js'), path.join(ROOT, 'attributes')];
  writeFileSync(attributes, '* filter=h\n');
  writeFileSync(target, 'not committed\n');
  const filter = { GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'core.attributesFile', GIT_CONFIG_VALUE_0: attributes, GIT_CONFIG_KEY_1: 'filter.h.clean', GIT_CONFIG_VALUE_1: 'echo x' };
  const filtered = await run(['--', 'npm', 'run', 'check'], { env: { ...claude('filtered'), ...filter }, stdout: PASSED, tree: null });
  assert.equal(filtered.calls[0].filter, 'echo x', 'the command still gets it');
  const { tree } = workingTree(PROJECT);
  writeFileSync(target, 'x\n');
  assert.notEqual(tree, head);
  assert.deepEqual(recorded('filtered').map((row) => row.tree), [tree]);
});

test('the counts keep the end of each stream, and a server the command leaves behind does not hold the run', async () => {
  const flood = await run(['--', 'npm', 'test'], { session: 'flood', stdout: `${'o'.repeat(200_000)}\n${PASSED}`, stderr: 'e'.repeat(200_000) });
  assert.deepEqual(recorded('flood').map((row) => row.pass), [7]);
  assert.equal(flood.stdout.length, 200_001 + PASSED.length, 'all of it passed through');
  const { spawn } = child({ stdout: PASSED, stays: true });
  const ended = await runToEnd({ file: 'x', cwd: PROJECT, env: {}, keep: true }, { spawn, drainMs: 5, out: sink(), err: sink() });
  assert.deepEqual([ended.status, ended.output], [0, `${PASSED}\n`]);

  // A reader that closes early, as `| head -1` does: the command still runs to its end, and its last lines are kept.
  const closed = new Writable({ write: (chunk, _, done) => done(Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })) });
  const during = async (stdout) => {
    stdout.write('first\n');
    await tick();
  };
  const cut = await runToEnd({ file: 'x', cwd: PROJECT, env: {}, keep: true }, { spawn: child({ stdout: PASSED, during }).spawn, out: closed, err: sink() });
  assert.deepEqual([cut.status, cut.output.endsWith(`${PASSED}\n`)], [0, true]);
});

const HOOKS = path.join(PLUGIN, 'scripts');
const CLI = path.join(PLUGIN, 'lib/cli.mjs');
const bash = (command, session) => hookCall(path.join(HOOKS, 'hook-bash.mjs'), {
  input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', session_id: session, agent_id: 'a1', cwd: PROJECT, tool_input: { command } }), env: claude(session), cwd: PROJECT,
});

test('no rule that refuses a command lets it run behind aidrian test run', async () => {
  const wrappers = ['aidrian test run --', 'rtk /opt/aidrian/bin/aidrian test run --', `node ${CLI} test run --`, `node -- ${CLI} test run --`, `bun run ${CLI} test run --`, '"$PLUGIN/bin/aidrian" test run --', 'FOO=1 env aidrian "test" run -- timeout 60', 'aidrian test run -- aidrian test run --'];
  const commands = [
    'npm run check', 'git commit --no-verify -m x', 'git commit --amend --no-edit', 'git switch -c other', 'git reset --hard HEAD^', 'git add -A',
    'cp README.md src/app.js', 'sed -i s/x/y/ src/app.js', 'pkill -f server', 'ps aux', 'ln -s ../node_modules node_modules', 'gh pr create --title x --body y',
    'aidrian decisions set 1 --answer yes', 'aidrian shell-init --install', 'bash -c "git switch -c other"',
  ];
  let n = 0;
  for (const command of commands) {
    n += 1;
    const plain = await bash(command, `rules-${n}`);
    assert.equal(plain.status, 2, `${command} is refused plainly`);
    // Every spelling before the first command, and one, in turn, before each other.
    for (const wrapper of n === 1 ? wrappers : [wrappers[n % wrappers.length]]) {
      const wrapped = await bash(`${wrapper} ${command}`, `rules-${n}`);
      assert.deepEqual([wrapped.status, wrapped.stderr.slice(0, 40)], [2, plain.stderr.slice(0, 40)], `${wrapper} ${command}`);
    }
  }
  // aidrian starts the command itself, so the shell looks up no alias of it.
  assert.equal(readInvocation(lexCommand('aidrian test run -- rm x')[0]).aliasWord, null);
  // aidrian runs none of these, so what follows still runs in the main checkout, with the shell as it was.
  const beside = path.join(ROOT, 'beside');
  // process-proof: the guard trusts a cd only into a folder git lists as a linked worktree of the same repository.
  execFileSync('git', ['worktree', 'add', '-q', '--detach', beside], { cwd: PROJECT });
  const move = `cd ${beside}`;
  assert.equal((await bash(`${move}; git switch -c other`, 'rules-shell')).status, 0, 'a plain cd does move the shell');
  for (const lead of [move, `pushd ${beside}`, `builtin ${move}`]) {
    assert.equal((await bash(`aidrian test run -- ${lead}; git switch -c other`, 'rules-shell')).status, 2, lead);
  }
  // aidrian gets the word the shell built, so what it runs is not told: no allow list lets it through as aidrian's own
  // command or as the one behind it, and a deny list that names aidrian still holds.
  const listed = (command, list) => gateDenial({ tool_name: 'Bash', agent_id: 'a', agent_type: 'reviewer', tool_input: { command } }, { agents: { reviewer: list }, names: { human: 'Sam' } }, { config: '.aidrian/config.json' }) === null;
  const own = { allow: ['Read', 'Bash(aidrian)', 'Bash(npm test)'] };
  for (const command of ['aidrian test changed', 'aidrian test run -- npm test', 'node -- /p/cli.mjs test run -- npm test']) assert.ok(listed(command, own), command);
  for (const lead of ["aidrian test run $'--'", 'aidrian test {run,--}', 'D=--; aidrian test run $D', 'aidrian test run $D/aidrian', 'aidrian test run `aidrian x`', `${'env '.repeat(8)}aidrian test run --`]) {
    for (const command of [`${lead} node -e x -- --test`, `${lead} npm test`]) assert.ok(!listed(command, own), command);
    assert.ok(!listed(`${lead} npm test`, { deny: ['Bash(aidrian)'] }), `${lead} under a deny list`);
  }
  // The delegate rule reads the code behind such a word, as behind any program word the shell builds.
  const delegate = 'node -e "require(\'child_process\').execSync(\'aidrian pr delegate 5\')" -- --test';
  for (const lead of ['', 'aidrian test run -- ', "aidrian test run $'--' ", 'aidrian test {run,--} ']) assert.equal((await bash(lead + delegate, 'rules-delegate')).status, 2, lead);
  // Not the wrapper: aidrian refuses each, so the words behind it run nothing, and it stays the command a rule judges.
  const gates = { agents: { reviewer: { allow: ['Bash(npm test)'] } }, names: { human: 'Sam' } };
  const allowed = (command) => gateDenial({ tool_name: 'Bash', agent_id: 'a', agent_type: 'reviewer', tool_input: { command } }, gates, { config: '.aidrian/config.json' }) === null;
  assert.ok(allowed('aidrian test run -- npm test'));
  for (const command of ['aidrian test run npm test', 'aidrian test run --quiet -- npm test', 'aidrian test run --', 'aidrian test changed -- npm test', 'node -r ./x.cjs aidrian test run -- npm test',
    'node ./x.mjs aidrian test run -- npm test', 'aidrian test run -- npm run build']) assert.ok(!allowed(command), command);
});

// The payload of a finished Bash call, as Claude Code sends it.
const post = (command, session, stdout, stderr = '') => hookCall(path.join(HOOKS, 'hook-bash-post.mjs'), {
  input: JSON.stringify({ hook_event_name: 'PostToolUse', tool_name: 'Bash', session_id: session, cwd: PROJECT, tool_input: { command }, tool_response: { stdout, stderr, interrupted: false } }), env: claude(session),
});

test('a foreground run the hook records a second time backs the same claims, and a pipe hides no failure it states', async () => {
  await run(['--', 'npm', 'run', 'check'], { session: 'twice', stdout: PASSED, tree: null });
  await post('aidrian test run -- npm run check', 'twice', PASSED);
  const rows = recorded('twice');
  assert.deepEqual(rows.map(({ at, ...row }) => row), [rows[1], rows[1]].map(({ at, ...row }) => row), 'two equal rows');
  const body = (line) => `gh pr create --draft --title x --body-file - <<'EOF'\n## Summary\n\n- x\n\n## Tests run\n\n- ${line}\nEOF`;
  const judge = (line, session) => prBody(body(line), { cwd: PROJECT, env: claude(session), input: { session_id: session }, listOpenPrs: () => [] });
  assert.equal(judge('`npm run check`: 7/7 pass', 'twice'), null);
  assert.equal(judge('`aidrian test run -- npm run check`: 7/7 pass', 'twice'), null, 'quoted as it was started');
  const denied = judge('`npm run check`: 8/8 pass', 'twice');
  assert.match(denied, /start `aidrian test run -- <command>`, with any `NAME=value` setting before `aidrian`, as `CI=1 aidrian test run -- npm test`, in the background: it records its own result as it ends/u);
  assert.match(judge('`npm run check`: 7/7 pass', 'nobody'), /a run in the background with no `aidrian test run --` before it/u);
  const claim = { clause: 'c', key: 'npm test', counts: [], commits: [] };
  assert.doesNotMatch(claimProblem([claim], [], { where: 'Your report' }), /aidrian test run/u, 'its row names no agent, so it backs no subagent\'s report');

  const piped = (stated) => checkRows({ command: 'aidrian test run -- npm test 2>&1 | tail', cwd: '/w', output: `${PASSED}aidrian test run: exit ${stated}, x\n`, exitZero: true, tree: () => TREE })[0].status;
  assert.deepEqual([piped(1), piped(0)], ['failed', 'passed']);
  assert.deepEqual(checkRows({ command: '$X/aidrian test run -- npm test', cwd: '/w', output: PASSED, exitZero: true, tree: () => TREE }), [], 'the shell may build another program there');
});

test('the row the hook adds for a run whose files changed under it names no tree either', async () => {
  // The files end as the commit has them, so a row that named the tree after the run would back the claim.
  const target = path.join(PROJECT, 'src/app.js');
  writeFileSync(target, 'before\n');
  const ran = await run(['--', 'npm', 'run', 'check'], { session: 'ends-clean', stdout: PASSED, tree: null, during: () => writeFileSync(target, 'x\n') });
  await post('aidrian test run -- npm run check', 'ends-clean', ran.stdout, ran.stderr);
  assert.deepEqual(recorded('ends-clean').map((row) => [row.status, row.tree, row.trackedTree, row.filesChanged]), [['passed', null, null, true], ['passed', null, null, true]]);
  const body = "gh pr create --draft --title x --body-file - <<'EOF'\n## Summary\n\n- x\n\n## Tests run\n\n- `npm run check`: 7/7 pass\nEOF";
  assert.match(prBody(body, { cwd: PROJECT, env: claude('ends-clean'), input: { session_id: 'ends-clean' }, listOpenPrs: () => [] }), /while its files changed/u);

  // Files another session changes after the run's own row is written, before the hook reads them: the run names another tree.
  const later = await run(['--', 'npm', 'run', 'check'], { session: 'changed-after', stdout: PASSED });
  await post('aidrian test run -- npm run check', 'changed-after', later.stdout, later.stderr);
  const [, hooks] = recorded('changed-after');
  assert.deepEqual([hooks.status, hooks.tree, hooks.trackedTree, hooks.filesChanged], ['passed', null, null, true]);
  const own = workingTree(PROJECT);

  // Two runs in one call on different files: the later run's tree is not the earlier one's.
  const first = `aidrian test run: exit 0, recorded as passed for session two-runs at tree ${'c'.repeat(12)}\n`;
  const second = await run(['--', 'npm', 'test'], { session: 'two-runs', stdout: PASSED, tree: () => own });
  await post('aidrian test run -- npm run check && aidrian test run -- npm test', 'two-runs', PASSED + second.stdout, first + second.stderr);
  assert.deepEqual(recorded('two-runs').slice(1).map((row) => [row.tree, row.trackedTree]), [[null, null], [null, null]]);

  // A shell that cannot write the session's folder still says what became of the files, and the hook, which can write it,
  // holds its own row to that. One that could not read git either says nothing of them, so the hook's own reading stands.
  const sealedState = path.join(ROOT, 'sealed-hook');
  writeFileSync(sealedState, '');
  for (const [session, trees, row] of [
    ['unsaved-changed', [TREE, { ...TREE, tree: 'b'.repeat(40) }], [null, null, true]],
    ['unsaved-same', [own, own], [own.tree, own.trackedTree, undefined]],
    ['unsaved-unread', [{}, {}], [own.tree, own.trackedTree, undefined]],
  ]) {
    const unsaved = await run(['--', 'npm', 'run', 'check'], { env: { ...claude(session), XDG_STATE_HOME: sealedState }, stdout: PASSED, tree: () => trees.shift() });
    assert.match(unsaved.stderr, /not recorded: this shell cannot write/u, session);
    await post('aidrian test run -- npm run check', session, unsaved.stdout, unsaved.stderr);
    assert.deepEqual(recorded(session).map((each) => [each.tree, each.trackedTree, each.filesChanged]), [row], session);
  }

  const said = (why) => ({ output: `${PASSED}aidrian test run: exit 0, recorded as passed for session s ${why}\nmore\n` });
  const [wrapped, changed] = ['aidrian test run -- npm test', said('at no tree, so it supports no pull request body: files changed while it ran')];
  assert.deepEqual(treelessRun(wrapped, said('at no tree, so it supports no pull request body: git could not read the files')), {});
  assert.deepEqual(treelessRun('aidrian test changed', changed), { filesChanged: true });
  assert.equal(treelessRun(wrapped, said('at tree abc')), null);
  assert.deepEqual([statedTrees(wrapped, said(`at tree ${'b'.repeat(12)}`)), statedTrees('npm test', said(`at tree ${'b'.repeat(12)}`))], [['b'.repeat(12)], []]);
  assert.equal(treelessRun('npm test', changed), null, 'a plain run that prints the line keeps its tree');
});

test('a run counts for the session its hooks file under, on each host, and an OpenCode child\'s does not count for its root', async () => {
  const plain = Object.fromEntries(Object.entries(process.env).filter(([name]) => !DETECT_VARS.includes(name) && !IDENTITY_VARS.includes(name)));
  const body = "gh pr create --draft --title x --body-file - <<'EOF'\n## Summary\n\n- x\n\n## Tests run\n\n- `npm run check`: 7/7 pass\nEOF";
  for (const [name, variables, root, counts] of [
    ['a Claude Code session or subagent', { CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'claude-root' }, 'claude-root', true],
    ['a Codex root', { CODEX_SESSION_ID: 'codex-root', CODEX_THREAD_ID: 'codex-root' }, 'codex-root', true],
    ['a Codex subagent', { CODEX_SESSION_ID: 'codex-parent', CODEX_THREAD_ID: 'codex-child' }, 'codex-parent', true],
    ['an OpenCode root', { OPENCODE: '1', OPENCODE_SESSION_ID: 'ses_root' }, 'ses_root', true],
    ['an OpenCode child', { OPENCODE: '1', OPENCODE_SESSION_ID: 'ses_child' }, 'ses_parent', false],
  ]) {
    const env = { ...plain, ...variables };
    const ran = await run(['--', 'env', 'CI=1', 'npm', 'run', 'check'], { env, stdout: PASSED, tree: null });
    assert.match(ran.stderr, /exit 0, recorded as passed for session /u, name);
    const denied = prBody(body, { cwd: PROJECT, env, input: { session_id: root }, listOpenPrs: () => [] });
    assert.equal(denied === null, counts, `${name}: ${denied}`);
  }
});

test('the installed command runs a real test in its own process, and aidrian test changed records itself', async () => {
  const { NODE_TEST_CONTEXT: _, ...env } = claude('real');
  // process-proof: only the installed command, started as a host starts it, shows its entry, its streams, and its exit status.
  const ran = spawnSync(path.join(PLUGIN, 'bin/aidrian'), ['test', 'run', '--', 'node', '--test', '--test-reporter=tap', 'passes.test.mjs'], { cwd: PROJECT, env, encoding: 'utf8' });
  assert.equal(ran.status, 0, ran.stderr);
  assert.match(ran.stdout, /^# pass 2$/mu);
  assert.match(ran.stderr, /^aidrian test run: exit 0, recorded as passed for session real at tree [0-9a-f]{12}\n$/mu);
  assert.deepEqual(recorded('real').map(({ command, status, pass, agentId }) => [command, status, pass, agentId]), [['node --test --test-reporter=tap passes.test.mjs', 'passed', 2, null]]);

  writeFileSync(path.join(PROJECT, '.aidrian/config.json'), JSON.stringify({ version: 1, testing: { changedCommand: 'printf "ℹ pass 3\\nℹ fail 0\\n" #' } }));
  writeFileSync(path.join(PROJECT, 'new.test.mjs'), '');
  const changed = await cliCall(['test', 'changed', '--base', 'HEAD'], { cwd: PROJECT, env: claude('changed') });
  assert.match(changed.stderr, /^aidrian test changed: exit 0, recorded as passed for session changed at tree [0-9a-f]{12}\n$/u);
  assert.match(changed.stdout, /\nℹ pass 3\nℹ fail 0\n$/u);
  assert.deepEqual(recorded('changed').map(({ command, status, pass, untrackedCode }) => [command, status, pass, untrackedCode]), [['aidrian test changed --base HEAD', 'passed', 3, ['new.test.mjs']]]);

  // The end lines a pull request body deny tells an agent to wait for are the ones each command prints as it passes.
  const going = { command: 'node --test', status: 'unjudged', pass: null, fail: null, tree: 't', trackedTree: 't', untrackedCode: [] };
  const said = claimFacts({ key: 'node --test', counts: [], commits: [] }, [going], { tree: 't', commitOf: () => 'abc' });
  const lines = [...said.matchAll(/`(aidrian test \w+: exit 0, recorded as passed) …`/gu)].map((each) => each[1]);
  assert.equal(lines.length, 2, said);
  for (const [line, stderr] of [[lines[0], changed.stderr], [lines[1], ran.stderr]]) {
    assert.ok(stderr.split('\n').some((each) => each.startsWith(`${line} `)), `${line}\n${stderr}`);
  }
});

test('a test command written with a setting runs through the wrapper with the setting before aidrian, as the deny shows', async () => {
  // The form every deny names, `CI=1 aidrian test run -- npm test`: the setting reaches the command through aidrian's
  // environment, and the hook and the wrapper key the run as the claim does.
  const ran = await run(['--', 'npm', 'test'], { session: 'prefixed', env: { ...claude('prefixed'), CI: '1' }, stdout: PASSED });
  assert.equal(ran.status, 0, ran.stderr);
  assert.equal(ran.calls[0].ci, '1');
  assert.deepEqual(recorded('prefixed').map(({ command, status }) => [command, status]), [['npm test', 'passed']]);
  assert.deepEqual(testRuns('CI=1 aidrian test run -- npm test', '/w').map(({ key }) => key), ['npm test']);
  assert.deepEqual(testRuns('CI=1 npm test', '/w').map(({ key }) => key), ['npm test'], 'the claim of the command as first written');
  // The setting after the `--` is refused, and the refusal names the form that runs.
  const after = await run(['--', 'CI=1', 'npm', 'test'], { session: 'prefixed-after' });
  assert.equal(after.status, 2);
  assert.match(after.stderr, /set a variable before `aidrian`, as `CI=1 aidrian test run -- npm test`\. Nothing ran\n$/u);
  assert.ok(claimProblem([{ clause: 'c', key: 'npm test', counts: [], commits: [] }], [], { where: 'x', byTree: true })
    .includes('start `aidrian test run -- <command>`, with any `NAME=value` setting before `aidrian`, as `CI=1 aidrian test run -- npm test`, in the background'));
});
