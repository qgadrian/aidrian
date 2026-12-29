import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { renameSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { stubGitSpawn } from '../plugins/aidrian/lib/git.mjs';
import { diffLines, fileAt, mergeBase, parents, resolve } from '../plugins/aidrian/lib/review/diff.mjs';
import { lex, matchBrackets } from '../scripts/code-shape-lex.mjs';
import { repo } from './review-run-fixture.mjs';

const remote = 'refs/remotes/origin/main';
// Leave exec to review and the runtime counter: regex methods and callbacks share that name.
const launches = new Set(['spawnSync', 'spawn', 'execFileSync', 'execFile', 'execSync', 'fork']);
const heavy = new Set([...launches, 'git', 'runGit', 'runProcess', 'runFixture', 'routeRepo']);

// A new run(id) or setup(t).run(id) may use an unchanged direct launcher elsewhere in this file.
function launchWrappers(tokens, pairs) {
  const names = new Set();
  const arrows = [];
  const blockEnds = [];
  for (const [i, token] of tokens.entries()) {
    if (i === blockEnds.at(-1)) blockEnds.pop();
    if (token.value === '{') blockEnds.push(pairs.get(i));
    if (token.value !== '=>') continue;
    let start = tokens[i - 1]?.value === ')' ? pairs.get(i - 1) : i - 1;
    if (tokens[start - 1]?.value === 'async') start--;
    if (tokens[start - 1]?.value !== '=' || tokens[start - 2]?.type !== 'word') continue;
    if (!['const', 'let', 'var'].includes(tokens[start - 3]?.value)) continue;
    let body = i + 1;
    if (tokens[body]?.value === '{' && tokens[body + 1]?.value === 'return') body += 2;
    if (tokens[body]?.value === '(') body++;
    const name = tokens[start - 2].value;
    const launch = launches.has(tokens[body]?.value) && tokens[body + 1]?.value === '(';
    if (launch) names.add(name);
    arrows.push({ name, launch, start: i, end: blockEnds.at(-1) ?? tokens.length });
  }
  // A local arrow settles a bare call. A member or a destructured setup result can still use the file's launcher.
  return (name, i) => {
    if (!names.has(name)) return false;
    if (['.', '?.'].includes(tokens[i - 1]?.value)) return true;
    const local = arrows.findLast((arrow) => arrow.name === name && arrow.start < i && i < arrow.end);
    return local?.launch ?? true;
  };
}

function changedCalls(source, addedAt) {
  const tokens = lex(source);
  const pairs = matchBrackets(tokens);
  const isWrapper = launchWrappers(tokens, pairs);
  const added = new Set(addedAt);
  const calls = [];
  for (const [i, token] of tokens.entries()) {
    if (token.type !== 'word' || tokens[i + 1]?.value !== '(') continue;
    const end = pairs.get(i + 1);
    if (end === undefined || tokens[i - 1]?.value === 'function') continue;
    const member = ['.', '?.'].includes(tokens[i - 1]?.value);
    const fixture = token.value === 'repo' && !member
      && tokens[i + 2]?.value === 't' && [',', ')'].includes(tokens[i + 3]?.value);
    if (!fixture && !heavy.has(token.value) && !isWrapper(token.value, i)) continue;
    if (tokens[end + 1]?.value === '{' && !member && tokens[i + 2]?.type !== 'str') {
      if (tokens[end + 1].line === tokens[end].line || tokens[i - 1]?.value === '*') continue;
      // A newline can end a call at top level or in a statement block, but not in an object or class body.
      const open = tokens.findLastIndex(({ value }, j) => j < i && value === '{' && pairs.get(j) > i);
      const blockAfter = ['=>', ')', '{', '}', ';', 'else', 'try', 'finally', 'do', 'static'];
      if (open > 0 && !blockAfter.includes(tokens[open - 1].value)) continue;
    }
    // Review edits confined to the interior of a multiline string or template segment: only its start has a token.
    if (tokens.slice(i, end + 1).some(({ line }) => added.has(line))) calls.push(token);
  }
  return calls;
}

// Only bounded locations and names reach the runner, never arguments, proof text or Git stderr.
const display = (text) => text.slice(0, 160).replace(/[^\p{L}\p{N}_$./-]/gu, '?');

function findings(files) {
  const reasons = new Set();
  const problems = [];
  for (const { file, source, addedAt } of files) {
    const lines = source.split(/\r?\n/u);
    for (const { line, value } of changedCalls(source, addedAt)) {
      const reason = /^\s*\/\/ process-proof:\s+(.+)$/u.exec(lines[line - 2])?.[1].trim();
      if (reason && !reasons.has(reason)) {
        reasons.add(reason);
        continue;
      }
      const where = `${display(file)}:${line} ${display(value)}`;
      problems.push(`${where}: run in process or put a unique // process-proof: <observable reason> on the line directly above this call.`);
    }
  }
  return problems;
}

function required(label, read) {
  try {
    const result = read();
    if (result != null) return result;
  } catch {
    // The diff helpers can throw with the full Git command and stderr, or return null.
  }
  throw new Error(`Cannot read ${label} for the process-proof check. Check the local Git history.`);
}

function comparisonBase(root, head, env) {
  if (env.GITHUB_ACTIONS !== 'true') return required(`merge base with ${remote}`, () => mergeBase(root, remote, head));
  // Release can check out a newer main than the triggering event. Only the checked-out commit matters.
  const [first, second] = required('HEAD parents', () => parents(root, head));
  if (!first) throw new Error('The process-proof check needs the first parent of HEAD. Check out full history.');
  if (env.GITHUB_EVENT_NAME === 'pull_request' && !second) {
    throw new Error('The process-proof check needs the pull request merge commit with both parents.');
  }
  return first;
}

// What the check read, { head, problems }: the commit it judged, so a red result can name it.
function inspect(root, env) {
  const head = required('HEAD', () => resolve(root, 'HEAD'));
  const from = comparisonBase(root, head, env);
  const { addedAt } = required('test diff', () => diffLines(root, from, head, ['test/'], { renames: true }));
  const files = [];
  for (const [file, lines] of Object.entries(addedAt)) {
    if (!file.startsWith('test/') || !file.endsWith('.mjs')) continue;
    const source = required(`committed ${display(file)}`, () => fileAt(root, head, file));
    files.push({ file, source, addedAt: lines });
  }
  return { head, problems: findings(files) };
}

const guard = (root, env) => inspect(root, env).problems;

// What a failing run says. Each site is a line of the committed module, which is not the file on disk: a session that
// has already removed a flagged call, or has just added one it has not committed, reads a verdict about another tree,
// so the message names the commit it is about and the command that reads it again.
function statement(head, problems) {
  const sites = problems.length === 1 ? '1 site' : `${problems.length} sites`;
  return [
    `Committed tests at ${display(head)}, not the working tree: ${sites}.`,
    ...problems.slice(0, 20),
    `Each line above is the committed module at ${display(head)}. Commit the test changes, then read the verdict again with`,
    'npm test -- test/test-process-growth.test.mjs',
  ].join('\n');
}

// Fails with the report, or returns when the commit holds no flagged site. The check below and the fixture of the
// committed-history case both fail through this, so neither reads a report the check itself would not raise.
function report(root, env) {
  const { head, problems } = inspect(root, env);
  if (problems.length) assert.fail(statement(head, problems));
}

test('new process-heavy calls in committed tests have a reason at each site', () => {
  report(path.resolve(import.meta.dirname, '..'), process.env);
});

test('a failing verdict names the committed head it judged, and how to read it again', () => {
  const head = 'a'.repeat(40);
  const [site] = findings([sample('git("status");')]);
  const message = statement(head, [site]);
  assert.match(message, new RegExp(`^Committed tests at ${head}, not the working tree: 1 site\\.`, 'u'));
  assert.ok(message.includes(site), 'the site itself stays in the message');
  assert.match(message, /Commit the test changes/u);
  assert.match(message, /npm test -- test\/test-process-growth\.test\.mjs/u);
  assert.match(statement(head, [site, site]), /: 2 sites\./u);
});

function sample(source, addedAt = source.split('\n').map((_, i) => i + 1), file = 'test/example.mjs') {
  return { file, source, addedAt };
}

test('each direct launch, Git call and expensive fixture needs its own proof', () => {
  const calls = [
    'spawnSync(cmd)', 'spawn(cmd)', 'execFileSync(cmd)', 'execFile(cmd)', 'execSync(cmd)', 'fork(file)',
    'git("status")', 'r.git("add", file)', 'runProcess(script)', 'runFixture(t)', 'routeRepo(t, {})', 'repo(t, opts)',
  ];
  const problems = findings([sample(calls.join(';\n'))]);
  assert.equal(problems.length, calls.length);
  for (const [i, call] of calls.entries()) {
    const name = call.split('(')[0].split('.').at(-1);
    assert.ok(problems[i].includes(`test/example.mjs:${i + 1}`) && problems[i].includes(name), call);
    assert.match(problems[i], /process-proof:/u);
  }
});

test('runGit needs proof when a call changes, not for its declaration or an unchanged call', () => {
  const call = 'assert.equal(runGit(["status"], dir).status, 0);';
  const problems = findings([sample(`function runGit(args, dir) {}\n${call}`)]);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /:2\b.*runGit.*process-proof:/u);
  assert.deepEqual(findings([sample(call, [])]), []);
  assert.deepEqual(findings([sample(`// process-proof: check the repository refusal status\n${call}`)]), []);
});

test('new calls through an existing direct launch wrapper count, including in a loop', () => {
  const source = [
    'const run = (...ids) => spawnSync(process.execPath, [script, ...ids], options);',
    'for (const id of ids) rejected(run(id));',
    'setup(t).run("local");',
  ].join('\n');
  const problems = findings([sample(source, [2, 3])]);
  assert.equal(problems.length, 2);
  assert.match(problems[0], /:2\b.*\brun\b/u);
  assert.match(problems[1], /:3\b.*\brun\b/u);
  assert.equal(findings([sample(source)]).length, 3);
  assert.equal(findings([sample('const launch = file => fork(file);\nlaunch(script);', [2])]).length, 1);
});

test('a local in-process arrow does not inherit a sibling launcher with the same name', () => {
  const source = [
    'test("in process", t => { const run = input => hookCall(script, { input });',
    '  run(input);',
    '  setup(t).run(id); });',
    'test("child", () => { const run = input => spawnSync(cmd, [input]);',
    '  for (const input of inputs) { run(input); } });',
    'function setup(t) { const run = (...ids) => spawnSync(cmd, ids); return { run }; }',
    'test("from setup", t => { const { run } = setup(t); run(id); });',
  ].join('\n');
  const problems = findings([sample(source, [2, 3, 5, 7])]);
  assert.equal(problems.length, 3);
  for (const [i, line] of [3, 5, 7].entries()) assert.ok(problems[i].includes(`:${line} run`));
});

test('only added token lines in the call count, even when only a nested argument changed', () => {
  const source = 'git("status");\nspawnSync(\n  cmd,\n\n  // args\n  makeArgs(\n    "new"\n  )\n);\ncheck();';
  const problems = findings([sample(source, [7])]);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /:2\b.*spawnSync/u);
  assert.deepEqual(findings([sample(source, [4, 5, 10])]), []);
  assert.deepEqual(findings([sample(source, [])]), []);
});

test('calls before standalone blocks still need proof', () => {
  for (const call of ['spawn(cmd)', 'r.git(cmd)', 'spawn("node")']) {
    const problems = findings([sample(`${call}\n{ check(); }`)]);
    assert.equal(problems.length, 1, call);
    assert.match(problems[0], /:1\b.*process-proof:/u);
  }
  assert.equal(findings([sample('test("case", () => { spawn(cmd)\n{ check(); } });')]).length, 1);
  assert.deepEqual(findings([sample('function spawn(cmd)\n{}')]), []);
  assert.deepEqual(findings([sample('const obj = { spawn(cmd)\n{} };')]), []);
  assert.deepEqual(findings([sample('class Runner { spawn(cmd)\n{} }')]), []);
});

test('declarations, examples and ordinary in-process calls need no proof', () => {
  const source = [
    'function git(...args) {}', 'const obj = { spawn() {} };', 'function repo(t, opts) {}',
    '"execFile(cmd)";', '`git(a)\\nspawn(cmd)`;', 'const pattern = /fork(file)/u;',
    '// runProcess()', '/* runFixture(t) */', 'const run = (x) => check(x);',
    'run(x); setup(t).run(x); cliCall(args); hookCall(script); forge.repo(t); repo(name);',
  ].join('\n');
  assert.deepEqual(findings([sample(source)]), []);
  assert.equal(findings([sample('`result: ${git("status")}`')]).length, 1);
});

test('proof is a standalone reason directly above one site, unique among changed sites', () => {
  const proof = '// process-proof: check the exit signal';
  for (const before of ['// process-proof:   ', `check(); ${proof}`, `${proof}\n`, `${proof}\n// unrelated`]) {
    assert.equal(findings([sample(`${before}\nspawn(cmd);`)]).length, 1, before);
  }
  assert.ok(findings([sample(`${proof}\nspawn(cmd); fork(file);`)]).length > 0);
  const first = sample(`  ${proof}\n  spawn(cmd);`);
  const second = sample(`${proof}  \nfork(file);`, [2], 'test/helper.mjs');
  assert.ok(findings([first, second]).some((line) => /duplicate|repeat|unique|reuse/iu.test(line)));
  assert.deepEqual(findings([first, { ...second, addedAt: [] }]), []);
  assert.deepEqual(findings([first, sample('// process-proof: observe IPC close\nfork(file);', [2], second.file)]), []);
});

test('diagnostics bound and sanitize locations without printing arguments', () => {
  const file = `test/\n\x1b${'a'.repeat(1000)}.mjs`;
  const [message] = findings([sample('git("not-for-output");', [1], file)]);
  assert.match(message, /:1\b.*git.*process-proof:/u);
  assert.doesNotMatch(message, /not-for-output|\p{Cc}/u);
  assert.ok(message.length <= 512);
});

const push = { GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: 'push' };
const pull = { ...push, GITHUB_EVENT_NAME: 'pull_request' };
const old = 'test/old.test.mjs';
const helper = 'test/nested/helper.mjs';
const self = 'test/test-process-growth.test.mjs';
// A read the check cannot make fails with that read itself, and never opens with the report of flagged sites.
const readFailure = (named) => (error) => named.test(error.message) && !/Committed tests at/u.test(error.message);
const original = 'git("status");\nrunProcess(\n  "old"\n);\n';
const rewrite = original.replace('"old"', '"new"');

function expectGrowth(problems) {
  assert.equal(problems.length, 3);
  assert.match(problems[0], /test\/nested\/helper\.mjs:1\b.*git/u);
  assert.match(problems[1], /test\/old\.test\.mjs:2\b.*runProcess/u);
  assert.match(problems[2], /test\/test-process-growth\.test\.mjs:1\b.*runFixture/u);
}

test('one committed history distinguishes push, release, pull request and local changes', (t) => {
  // process-proof: compare actual rename hunks and argument edits across diverging branches.
  const r = repo(t, {
    baseFiles: {
      [old]: original, 'test/moved.mjs': 'fork(file);\n', 'test/gone.mjs': 'spawn(cmd);\n',
      'test/main.mjs': 'git("before");\n', 'package.json': '{"version":"1.0.0"}\n',
    },
    change(write, dir) {
      renameSync(path.join(dir, 'test/moved.mjs'), path.join(dir, 'test/renamed.mjs'));
      unlinkSync(path.join(dir, 'test/gone.mjs'));
      write(old, rewrite);
      write(helper, 'r.git("status");\n');
      write(self, 'runFixture(t);\n');
      write('test/example.txt', 'spawn(cmd);\n');
      write('src/other.mjs', 'spawn(cmd);\n');
    },
  });
  assert.throws(() => guard(r.dir, {}), readFailure(/origin\/main/u));
  assert.throws(() => guard(r.dir, pull), readFailure(/merge|second parent/iu));
  // process-proof: a tracking ref already at the pushed tip must not hide that commit.
  r.git('update-ref', remote, 'HEAD');
  expectGrowth(guard(r.dir, push));
  // process-proof: the release event names an earlier commit than the checkout being tested.
  const release = { ...push, GITHUB_WORKFLOW: 'Release', GITHUB_SHA: r.git('rev-parse', 'main') };
  r.write('package.json', '{"version":"1.0.1"}\n');
  r.write(helper, 'check();\n');
  expectGrowth(guard(r.dir, release));
  r.write(helper, 'r.git("status");\n');
  const tip = r.commit('no test changes at the tip');
  assert.deepEqual(guard(r.dir, release), []);

  // process-proof: a root commit lacks the first parent required by Actions.
  r.git('switch', '-q', 'main');
  assert.throws(() => guard(r.dir, push), readFailure(/first parent/iu));
  r.write('test/main.mjs', 'git("already on main");\n');
  const base = r.commit('independent test work');
  // process-proof: only the merge relative to its first parent excludes work already on main.
  r.git('merge', '-q', '--no-ff', '-m', 'synthetic pull request', 'feat');
  expectGrowth(guard(r.dir, pull));

  // process-proof: the local comparison must start at the fork, not the newer main tip.
  r.git('update-ref', remote, base);
  // process-proof: an unrelated final commit on the topic must not clear an earlier violation.
  r.git('switch', '-q', 'feat');
  expectGrowth(guard(r.dir, {}));
  r.write(old, original);
  r.write(helper, '// process-proof: verify the staged paths\nr.git("status");\n');
  r.write(self, 'check();\n');
  // The fix is on disk and not committed: the verdict is still the commit's, and its message says whose it is. The
  // commit expected here is the fixture's own tip, so a check that scanned the right commit and reported the one it
  // compares against would not pass.
  const onDisk = inspect(r.dir, {});
  expectGrowth(onDisk.problems);
  assert.notEqual(tip, base, 'the tip and the commit the change is read against are two commits');
  assert.equal(onDisk.head, tip, 'the commit it judged, not the base it read the change against');
  assert.throws(() => report(r.dir, {}), (error) => error.message.startsWith(`Committed tests at ${tip}, not the working tree: 3 sites.`)
    && error.message.includes('test/old.test.mjs:2 runProcess'), 'the failure the check raises carries the report');
  r.commit('remove the launches and explain the Git call');
  assert.deepEqual(guard(r.dir, {}), []);
  assert.throws(() => guard(path.join(r.dir, 'absent'), {}), readFailure(/HEAD/u));

  let failedRead = 'show';
  stubGitSpawn((program, args, options) => {
    if (args.includes(failedRead)) return { status: 1, stderr: 'unavailable' };
    // process-proof: real history must still resolve when only a later Git read fails.
    return spawnSync(program, args, options);
  });
  t.after(() => stubGitSpawn());
  assert.throws(() => guard(r.dir, {}), readFailure(/test\/nested\/helper\.mjs/u));
  failedRead = 'diff';
  assert.throws(() => guard(r.dir, {}), readFailure(/diff/iu));
});
