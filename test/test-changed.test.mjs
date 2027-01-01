// `aidrian test changed` with `testing.changedAlso` (lib/test-changed.mjs alsoTests): the tests a rule adds for changed
// paths that no test names. test/check-runs.test.mjs holds the rest of the selection.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { checkRows } from '../plugins/aidrian/lib/check-runs.mjs';
import { runGit, stubGitSpawn } from '../plugins/aidrian/lib/git.mjs';
import { alsoTests, changeBase, changedFiles, closestTests, patternsOf, rankedTests, touchedTests } from '../plugins/aidrian/lib/test-changed.mjs';
import { cliCall } from './cli-call.mjs';

const RULES = [
  { paths: ['test/**/*.test.mjs'], tests: ['test/setup.test.mjs'] },
  { paths: ['skills/**', 're:^docs/.*\\.md$'], tests: ['test/setup.test.mjs', 'test/text.test.mjs'] },
];

test('a rule adds its tests, each once, when one of its paths matches a changed file', () => {
  assert.deepEqual(alsoTests(['test/new.test.mjs'], RULES), ['test/setup.test.mjs']);
  assert.deepEqual(alsoTests(['test/new.test.mjs', 'skills/a/SKILL.md'], RULES), ['test/setup.test.mjs', 'test/text.test.mjs']);
  assert.deepEqual(alsoTests(['docs/deep/a.md'], RULES), ['test/setup.test.mjs', 'test/text.test.mjs']);
  assert.deepEqual(alsoTests(['lib/a.mjs', 'docs/a.txt'], RULES), []);
  assert.deepEqual([alsoTests([], [{ paths: ['**'], tests: ['test/setup.test.mjs'] }]), alsoTests(['a'], undefined)], [[], []], 'no change, or no rule, adds nothing');
  // The catch-all the docs offer for a test no changed path names (docs/hooks.md#push-first, docs/config.md#testing)
  // fires on any change at all, so a name git carries through `-z`, such as one holding a newline, is no exception.
  assert.deepEqual(alsoTests(['guides/two\nlines.md'], [{ paths: ['**'], tests: ['test/setup.test.mjs'] }]), ['test/setup.test.mjs'],
    'the documented catch-all fires on a changed path whose name holds a line separator');
});

test('aidrian test changed lists and runs the tests testing.changedAlso adds, and stops on a rule it cannot follow', async (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-test-changed-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const write = (file, text) => {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  };
  const config = (changedAlso, more = {}) => write('.aidrian/config.json', JSON.stringify({ version: 1, testing: { changedAlso, ...more } }));
  config(RULES);
  write('package.json', JSON.stringify({ scripts: { test: 'exit 7' } }));
  write('test/setup.test.mjs', '');
  write('test/text.test.mjs', '');
  // process-proof: the change is what git itself lists, an untracked file beside a real commit, with a base that moved on.
  const git = (...args) => execFileSync('git', args, { cwd: dir });
  // process-proof: git itself makes the first commit the change is read against.
  for (const args of [['init', '-q', '-b', 'work'], ['add', '-A'], ['commit', '-q', '-m', 'first'], ['switch', '-q', '-c', 'base']]) git(...args);
  write('lib/merged-by-others.mjs', '');
  // process-proof: git itself makes the base that moved on after the branch left it.
  for (const args of [['add', '-A'], ['commit', '-q', '-m', 'second'], ['switch', '-q', 'work']]) git(...args);
  const changed = (...args) => cliCall(['test', 'changed', '--base', 'HEAD', ...args], { cwd: dir, env: process.env });

  // A new test file: nothing names it, and the check that reads the whole folder runs beside it.
  write('test/new.test.mjs', '');
  assert.deepEqual(changedFiles(dir, 'base'), ['test/new.test.mjs'], 'what others merged into the base since is no part of the change');
  // So a --base that has moved on names the commit the comparison runs from, its fork point, and not that branch's tip.
  assert.equal(changeBase(dir, { base: 'base' }), changeBase(dir, { base: 'HEAD' }), 'the base a run names is the base it used');
  // Every list says how many files it holds and the base it was read against, on stderr, so stdout stays the list alone.
  // `left` is the block that names every file the limit held back, which follows the counted line on stderr; with none
  // held back the line is the whole of stderr, so the regular expression stays anchored at its end.
  const quoted = (text) => text.replace(/[().]/gu, '\\$&');
  const leftOut = (...files) => `aidrian test changed: left to CI \\(testing\\.changedLimit \\d+\\):\\n${files.map(quoted).join('\\n')}\\n`;
  const counted = (tests, rest = '', left = '') => new RegExp(`^aidrian test changed: ${tests} test file\\(s\\) against \\w+${quoted(rest)}\\n${left}$`, 'u');
  const first = await changed('--list');
  assert.deepEqual([first.status, first.stdout], [0, 'test/new.test.mjs\ntest/setup.test.mjs\n']);
  assert.match(first.stderr, counted(2));
  write('skills/a/SKILL.md', 'x\n');
  assert.equal((await changed('--list')).stdout, 'test/new.test.mjs\ntest/setup.test.mjs\ntest/text.test.mjs\n');
  // A configured command gets them after the touched ones, and its status is the run's.
  config(RULES, { changedCommand: 'test 3 = 4 #' });
  const ran = await changed();
  assert.deepEqual([ran.status, ran.stderr], [1, '\naidrian test changed: exit 1, not recorded: the host names no session to this shell\n'], 'the last line is the real exit status, and what became of the record, on a line of its own');
  assert.match(ran.stdout, /: test 3 = 4 # test\/new\.test\.mjs test\/setup\.test\.mjs test\/text\.test\.mjs$/mu);

  // process-proof: only git makes a commit with no parent, which shares no history with the branch.
  const alone = git('commit-tree', '-m', 'alone', 'base^{tree}').toString().trim();
  assert.ok(changedFiles(dir, alone).includes('lib/merged-by-others.mjs'), 'a base with no common commit is read as it is');
  for (const base of ['--output=victim.txt', '--cached', 'gone']) {
    assert.equal(changeBase(dir, { base }), null, base);
    const refused = await cliCall(['test', 'changed', `--base=${base}`], { cwd: dir, env: process.env });
    assert.deepEqual([refused.status, refused.stderr], [2, `aidrian test changed: git cannot read the change against ${base}; pass --base <revision>\n`]);
  }
  assert.ok(!existsSync(path.join(dir, 'victim.txt')));

  // Git quotes this name in a list with no -z, and no rule then matches it.
  config([{ paths: ['guides/se\u00f1al.md'], tests: ['test/text.test.mjs'] }]);
  write('guides/se\u00f1al.md', '');
  assert.match((await changed('--list')).stdout, /^test\/text\.test\.mjs$/mu);
  for (const [what, call, answer] of [['search', 'grep', { status: 128, stdout: '', stderr: '' }], ['list', 'ls-files', { status: 0, stdout: 'test/new.te', stderr: '', error: Object.assign(new Error('cut'), { code: 'ENOBUFS' }) }]]) {
    // process-proof: every other git call of the command answers for real beside the one that fails.
    stubGitSpawn((program, args, options) => (args.includes(call) ? answer : spawnSync(program, args, options)));
    try {
      const stopped = await changed();
      assert.deepEqual([stopped.status, stopped.stdout], [2, ''], `a ${what} git could not finish`);
    } finally {
      stubGitSpawn();
    }
  }
  // Forced colour writes its codes into a list of names. A helper brings its test through the command itself too.
  // process-proof: git alone reads this setting of the repository.
  git('config', 'color.ui', 'always');
  config([], { changedCommand: 'c8 node --test' });
  write('lib/served.mjs', '');
  write('test/helper.mjs', "import '../lib/served.mjs';\n");
  write('test/served.test.mjs', "import './helper.mjs';\n");
  write('shared/linked.mjs', "import '../test/helper.mjs';\n");
  symlinkSync('../shared/linked.mjs', path.join(dir, 'test/linked.test.mjs'));
  // process-proof: the helper and its test must be old, so only the search finds them.
  for (const args of [['add', '-A'], ['commit', '-q', '-m', 'served']]) git(...args);
  write('lib/served.mjs', 'export {};\n');
  assert.equal((await changed('--list')).stdout, 'test/helper.mjs\ntest/linked.test.mjs\ntest/served.test.mjs\n', 'a symbolic link too, which git does not search');
  config([], { changedCommand: 'true', changedLimit: 1 });
  const note = '1 more touch the change and are left to CI (testing.changedLimit 1), --all runs them';
  const capped = await changed('--list');
  assert.deepEqual([capped.status, capped.stdout], [0, 'test/helper.mjs\ntest/served.test.mjs\n']);
  // Which file, not only how many: a reader of a capped exit 0 must see whether the test that covers their own change is
  // among the ones the run never exercised, without running the command twice and diffing the two lists.
  const named = 'aidrian test changed: left to CI (testing.changedLimit 1):\ntest/linked.test.mjs\n';
  assert.match(capped.stderr, counted(2, `; ${note}`, leftOut('test/linked.test.mjs')), 'the list names the file it left out, and never in silence');
  assert.ok(!capped.stdout.includes('test/linked.test.mjs'), 'and stdout stays the file list a runner is given');
  const capRun = await changed();
  assert.match(capRun.stdout, new RegExp(`^aidrian test changed: 2 test file\\(s\\) against \\w+; ${note.replace(/[().]/gu, '\\$&')}: true test/helper\\.mjs test/served\\.test\\.mjs$`, 'mu'));
  assert.ok(capRun.stderr.includes(named), 'the run form names it too, on stderr, where stdout is the line that names the command');
  assert.ok(!capRun.stdout.includes('test/linked.test.mjs'), 'and never in the command the run line names');
  const all = await changed('--list', '--all');
  assert.deepEqual([all.status, all.stdout], [0, 'test/helper.mjs\ntest/linked.test.mjs\ntest/served.test.mjs\n']);
  assert.match(all.stderr, counted(3), '--all leaves none out, and says so by naming no more');
  assert.ok(!all.stderr.includes('left to CI'), 'and names none as left out');
  config([], { changedCommand: 'c8 node --test' });
  // As a tracked folder that a file replaced looks to git until its removal is staged: a listed path below a file.
  const listing = (args, cwd, options) => {
    // process-proof: the search must meet the real files on disk while the listing holds one path that is gone
    const real = runGit(args, cwd, options);
    return args[0] === 'ls-files' ? { ...real, stdout: `${real.stdout}test/helper.mjs/old.test.mjs\0` } : real;
  };
  assert.deepEqual(touchedTests(dir, ['lib/served.mjs'], listing), ['test/helper.mjs', 'test/linked.test.mjs', 'test/served.test.mjs'], 'a listed path below a file is not on disk');
  write('--test-only.test.mjs', '');
  const dashed = await changed();
  assert.deepEqual([dashed.status, dashed.stdout], [2, '']);
  assert.match(dashed.stderr, /--test-only\.test\.mjs starts with a dash/u);
  rmSync(path.join(dir, '--test-only.test.mjs'));

  write('test/typed.test.ts', '');
  config([{ paths: ['**'], tests: ['test/typed.test.ts'] }]);
  const typed = await changed();
  assert.deepEqual([typed.status, typed.stdout], [2, '']);
  assert.match(typed.stderr, /names test\/typed\.test\.ts, which the default command does not load: set testing\.changedCommand/u);

  config([{ paths: ['**'], tests: ['test/setup.test.mjs', 'test/gone.test.mjs'] }]);
  for (const args of [['--list'], []]) {
    const gone = await changed(...args);
    assert.deepEqual([gone.status, gone.stdout], [2, ''], 'a rule whose test is gone never passes in silence');
    assert.match(gone.stderr, /testing\.changedAlso names test\/gone\.test\.mjs, which is no file here/u);
  }
  for (const rules of [{}, [{ paths: ['**'] }], [{ paths: [], tests: ['a'] }], [{ paths: ['re:('], tests: ['a'] }], [{ paths: ['**'], tests: ['../a'] }], [{ paths: ['**'], tests: ['/a'] }], [{ paths: ['**'], tests: ['--test-only'] }], [{ paths: ['**'], tests: ['a'], when: 1 }]]) {
    config(rules);
    const bad = await changed('--list');
    assert.notEqual(bad.status, 0, JSON.stringify(rules));
    assert.match(bad.stderr, /"testing\.changedAlso" must be a list of \{ "paths": \[globs\], "tests": \[test files\] \}/u, JSON.stringify(rules));
  }
});

test("with no --base the change is read against the integration branch, not the branch's own pushed copy", async (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-changed-base-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const write = (file, text) => {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  };
  write('package.json', JSON.stringify({ scripts: { test: 'true' } }));
  write('lib/early.mjs', '');
  write('lib/late.mjs', '');
  write('test/early.test.mjs', "import '../lib/early.mjs';\n");
  write('test/late.test.mjs', "import '../lib/late.mjs';\n");
  // The second update-ref is the copy a push of this branch leaves, which the commit after it puts behind HEAD.
  for (const step of [['init', '-q', '-b', 'slice'], ['add', '-A'], ['commit', '-q', '-m', 'base'],
    ['update-ref', 'refs/remotes/origin/main', 'HEAD'],
    () => write('lib/early.mjs', 'export const early = 1;\n'), ['add', '-A'], ['commit', '-q', '-m', 'early'],
    ['update-ref', 'refs/remotes/origin/slice', 'HEAD'],
    () => write('lib/late.mjs', 'export const late = 1;\n'), ['add', '-A'], ['commit', '-q', '-m', 'late']]) {
    if (typeof step === 'function') {
      step();
      continue;
    }
    // process-proof: git itself writes this branch's history and the remote-tracking refs a push of it leaves behind.
    execFileSync('git', step, { cwd: dir });
  }
  // process-proof: the base the selection must use is the merge base git itself finds between the two refs above.
  const forked = execFileSync('git', ['merge-base', 'HEAD', 'refs/remotes/origin/main'], { cwd: dir }).toString().trim();

  assert.equal(changeBase(dir, {}), forked, 'where the branch left the default branch, not refs/remotes/origin/slice');
  assert.deepEqual(changedFiles(dir, forked), ['lib/early.mjs', 'lib/late.mjs'], 'so a commit already pushed is part of the change');
  const listed = await cliCall(['test', 'changed', '--list'], { cwd: dir, env: process.env });
  assert.deepEqual([listed.status, listed.stdout], [0, 'test/early.test.mjs\ntest/late.test.mjs\n'], "the pushed commit's test runs before the next push");
  assert.equal(listed.stderr, `aidrian test changed: 2 test file(s) against ${forked}\n`, 'the list says which base it was read against');

  // A limit must not let the pushed commit's test take the place of the unpushed one's: the wider base would then
  // remove a test from the local run, which is the failure this selection exists to prevent.
  mkdirSync(path.join(dir, '.aidrian'), { recursive: true });
  const limited = async (changedLimit) => {
    writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, testing: { changedLimit } }));
    return cliCall(['test', 'changed', '--list'], { cwd: dir, env: process.env });
  };
  const one = await limited(1);
  assert.deepEqual([one.status, one.stdout], [0, 'test/late.test.mjs\n'], 'the one slot goes to the test the next push adds, not the pushed one it ranks level with');
  // And it names the test it left to CI: the pushed commit's, so a reader sees that the run covered the next push alone.
  assert.match(one.stderr, /^aidrian test changed: 1 test file\(s\) against \w+; 1 more touch the change and are left to CI \(testing\.changedLimit 1\), --all runs them\naidrian test changed: left to CI \(testing\.changedLimit 1\):\ntest\/early\.test\.mjs\n$/u);
  const two = await limited(2);
  assert.deepEqual([two.status, two.stdout], [0, 'test/early.test.mjs\ntest/late.test.mjs\n'], 'and the pushed commit\'s test takes the next slot, where there is one');
  assert.match(two.stderr, /^aidrian test changed: 2 test file\(s\) against \w+\n$/u, 'nothing left out, so the line names none');

  // A failed read of the unpushed part is no empty one: it would pass for a branch with nothing unpushed and drop that
  // protection under an ordinary notice. A remote-tracking ref pruned between the lookup and the diff reaches it.
  const copyDiff = (args) => args.includes('diff') && args.includes('refs/remotes/origin/slice');
  // process-proof: every other git call of the command answers for real beside the diff against the copy that fails.
  stubGitSpawn((program, args, options) => (copyDiff(args) ? { status: 128, stdout: '', stderr: '' } : spawnSync(program, args, options)));
  try {
    const unread = await cliCall(['test', 'changed', '--list'], { cwd: dir, env: process.env });
    assert.deepEqual([unread.status, unread.stdout], [2, ''], 'no selection at all, rather than one short of its protection');
    assert.match(unread.stderr, /could not read the change against origin\/slice, so no test was chosen/u);
  } finally {
    stubGitSpawn();
  }

  // An explicit base is the whole comparison: a commit outside it must not rank its files, least of all while the run
  // names that base. Under --base HEAD only the uncommitted edit counts, and by name its test holds the one place.
  write('lib/core.mjs', '');
  write('test/aaa.test.mjs', "import '../lib/core.mjs';\n");
  write('test/zzz.test.mjs', '');
  for (const step of [['add', '-A'], ['commit', '-q', '-m', 'core'],
    () => write('test/zzz.test.mjs', "import '../lib/core.mjs';\n"), ['add', '-A'], ['commit', '-q', '-m', 'zzz']]) {
    if (typeof step === 'function') {
      step();
      continue;
    }
    // process-proof: the commit that edits a test file, which the copy's comparison would rank first, must be real history.
    execFileSync('git', step, { cwd: dir });
  }
  write('lib/core.mjs', 'export const core = 1;\n');
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, testing: { changedLimit: 1 } }));
  const given = await cliCall(['test', 'changed', '--list', '--base', 'HEAD'], { cwd: dir, env: process.env });
  assert.deepEqual([given.status, given.stdout], [0, 'test/aaa.test.mjs\n'], 'the unpushed commit that edited test/zzz.test.mjs ranks nothing here');
  assert.match(given.stderr, /^aidrian test changed: 1 test file\(s\) against \w+; 1 more touch the change and are left to CI/u);

  // Accepted residual, and the limit's doing none of it: a file a commit edited and a later one restored is no part of
  // the change, though it differs from the pushed copy, so its test is not selected and no notice names it.
  write('lib/early.mjs', '');
  for (const step of [['add', '-A'], ['commit', '-q', '-m', 'restore early']]) {
    // process-proof: the restoring commit must be real history for the diff against the base to come out empty.
    execFileSync('git', step, { cwd: dir });
  }
  // Under a limit wide enough to drop nothing, so the comparison against the copy runs and still adds no path: `keep`
  // orders and holds back what the change has, and never puts back what the base left out.
  writeFileSync(path.join(dir, '.aidrian/config.json'), JSON.stringify({ version: 1, testing: { changedLimit: 10 } }));
  const restored = await cliCall(['test', 'changed', '--list'], { cwd: dir, env: process.env });
  assert.equal(restored.status, 0);
  assert.ok(!restored.stdout.includes('test/early.test.mjs'), 'the restored file matches the base, so nothing selects its test');
  assert.doesNotMatch(restored.stderr, /more touch the change/u, 'and no limit left it out: the base did, which --all cannot undo');
  assert.deepEqual((await cliCall(['test', 'changed', '--list', '--all'], { cwd: dir, env: process.env })).stdout, restored.stdout, '--all gives the same selection');
  rmSync(path.join(dir, '.aidrian'), { recursive: true, force: true });

  // With no copy of the default branch to fork from, the branch's own remote copy is the base, as the commit it names.
  // process-proof: the commit the fallback must name is the one git itself records for that ref.
  const copy = execFileSync('git', ['rev-parse', 'refs/remotes/origin/slice'], { cwd: dir }).toString().trim();
  assert.equal(changeBase(dir, { defaultBranch: 'never-fetched' }), copy, 'the commit changedFiles compares against, not the ref it would read it from');

  // A default branch that resolves but shares no commit with HEAD, as an orphan branch or a shallow checkout leaves, is
  // no base either: its tree is unrelated. The remote copy must still be reached, and with neither there is no base.
  // process-proof: only git makes a commit with no parent, which shares no history with this branch.
  const alone = execFileSync('git', ['commit-tree', '-m', 'alone', 'HEAD^{tree}'], { cwd: dir }).toString().trim();
  for (const step of [['update-ref', 'refs/remotes/origin/unrelated', alone]]) {
    // process-proof: the remote-tracking ref of that unrelated history is git's own, as a fetch would leave it.
    execFileSync('git', step, { cwd: dir });
  }
  assert.equal(changeBase(dir, { defaultBranch: 'unrelated' }), copy, 'the remote copy, never the unrelated tip');
  assert.equal(changeBase(dir, { base: 'refs/remotes/origin/unrelated' }), alone, 'a caller asking for it by --base still gets the comparison it asked for');
  for (const step of [['update-ref', '-d', 'refs/remotes/origin/slice']]) {
    // process-proof: the branch must really lose its remote copy, as a prune leaves it, for the last base to be none.
    execFileSync('git', step, { cwd: dir });
  }
  assert.equal(changeBase(dir, { defaultBranch: 'unrelated' }), null, 'and with no remote copy either, no base at all');
});

test('the pass against the pushed copy spends its limit only on tests the selection can keep', async (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-recent-cap-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const write = (file, text) => {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  };
  write('package.json', JSON.stringify({ scripts: { test: 'true' } }));
  write('.aidrian/config.json', JSON.stringify({ version: 1, testing: { changedLimit: 1 } }));
  write('lib/pushed.mjs', '');
  write('lib/fresh.mjs', '');
  // Equally close to the change, and named so that the pushed one wins by name alone: aaa before zzz.
  write('test/aaa-pushed.test.mjs', "import '../lib/pushed.mjs';\n");
  write('test/zzz-fresh.test.mjs', "import '../lib/fresh.mjs';\n");
  write('test/restored.test.mjs', 'const at = 0;\n');
  // A test file a pushed commit edited and an unpushed one restored: it differs from the pushed copy, where it is rank 0,
  // and not from the base, so the selection does not hold it.
  for (const step of [['init', '-q', '-b', 'slice'], ['add', '-A'], ['commit', '-q', '-m', 'base'],
    ['update-ref', 'refs/remotes/origin/main', 'HEAD'],
    () => write('lib/pushed.mjs', 'export const pushed = 1;\n'),
    () => write('test/restored.test.mjs', 'const at = 1;\n'), ['add', '-A'], ['commit', '-q', '-m', 'pushed'],
    ['update-ref', 'refs/remotes/origin/slice', 'HEAD'],
    () => write('lib/fresh.mjs', 'export const fresh = 1;\n'),
    () => write('test/restored.test.mjs', 'const at = 0;\n'), ['add', '-A'], ['commit', '-q', '-m', 'unpushed']]) {
    if (typeof step === 'function') {
      step();
      continue;
    }
    // process-proof: both diffs must be git's own for the restored file to be in one of them and not the other.
    execFileSync('git', step, { cwd: dir });
  }
  const capped = await cliCall(['test', 'changed', '--list'], { cwd: dir, env: process.env });
  assert.deepEqual([capped.status, capped.stdout], [0, 'test/zzz-fresh.test.mjs\n'],
    'the one place goes to the unpushed change, not to a test only the pushed commit selects');
  assert.match(capped.stderr, /1 more touch the change and are left to CI/u);
  assert.ok(!capped.stdout.includes('test/restored.test.mjs'), 'and the restored test file is no part of the change, so it took no place');

  // A lookup of the pushed copy git could not finish is not a branch without one. Read as absence it would take this
  // protection away in silence, and the one place would go to the test only the pushed commit selects.
  const lookup = (program, args, options) => (args.includes('--verify') && args.includes('refs/remotes/origin/slice')
    ? { status: 128, stdout: '', stderr: '' }
    // process-proof: every other call answers from the real repository, so only the copy's lookup differs.
    : spawnSync(program, args, options));
  try {
    stubGitSpawn(lookup);
    const unread = await cliCall(['test', 'changed', '--list'], { cwd: dir, env: process.env });
    assert.deepEqual([unread.status, unread.stdout], [2, ''], 'so the command stops rather than spend the place on a pushed test');
    assert.match(unread.stderr, /could not read the branch's remote copy/u);
  } finally {
    stubGitSpawn();
  }

  // A copy git ignores, a ref file holding no commit id, is a branch with no copy by git's own answer: it answers for
  // that name as it answers for one it does not hold, so the pass that protects the unpushed change has nothing to
  // compare against, and the selection is the one the integration branch gives on its own.
  writeFileSync(path.join(dir, '.git/refs/remotes/origin/slice'), 'not-a-commit-id\n');
  const ignoredCopy = await cliCall(['test', 'changed', '--list'], { cwd: dir, env: process.env });
  assert.deepEqual([ignoredCopy.status, ignoredCopy.stdout], [0, 'test/aaa-pushed.test.mjs\n'], 'the cap runs with no protected set to keep');
});

test('a read git could not finish stops the command, and an answer of no common ancestor does not', async (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-ancestry-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const write = (file, text) => {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  };
  write('package.json', JSON.stringify({ scripts: { test: 'true' } }));
  write('lib/pushed.mjs', '');
  write('lib/fresh.mjs', '');
  write('test/pushed.test.mjs', "import '../lib/pushed.mjs';\n");
  write('test/fresh.test.mjs', "import '../lib/fresh.mjs';\n");
  const made = [];
  for (const step of [['init', '-q', '-b', 'slice'], ['add', '-A'], ['commit', '-q', '-m', 'base'],
    ['update-ref', 'refs/remotes/origin/main', 'HEAD'],
    () => write('lib/pushed.mjs', 'export const pushed = 1;\n'), ['add', '-A'], ['commit', '-q', '-m', 'pushed'],
    ['update-ref', 'refs/remotes/origin/slice', 'HEAD'], ['rev-parse', 'HEAD'],
    () => write('lib/fresh.mjs', 'export const fresh = 1;\n'), ['add', '-A'], ['commit', '-q', '-m', 'unpushed'],
    // The fork point, for a ref the permission cases point at a commit that is really there, so that a readable ref
    // answers with a base of its own and only an unreadable one falls to the copy.
    ['rev-parse', 'HEAD~2']]) {
    if (typeof step === 'function') {
      step();
      continue;
    }
    // process-proof: both the integration ref and the pushed copy must be git's own for the ancestry to be real.
    made.push(execFileSync('git', step, { cwd: dir }).toString().trim());
  }
  const copy = made.find((out) => /^[0-9a-f]{40}$/u.test(out));
  const forked = made.at(-1);
  const list = () => cliCall(['test', 'changed', '--list'], { cwd: dir, env: process.env });

  // Git answers the ancestry question with 1 and nothing when it sees no common ancestor, and with any other status
  // when it could not answer: a missing object, or a call that timed out. The first is an answer, the second is not.
  // The plugin's calls carry its gate settings, so the subcommand is an argument among them, never the first.
  // `statusOf` gives the status for the revision each question is about, the last word of the call, or null to let the
  // real repository answer it: the integration ref and the pushed copy must be able to fail apart, since a run that
  // read one failure as absence and fell through to the other would pass a test that failed both.
  const ancestry = (statusOf) => (program, args, options) => {
    const status = args.includes('merge-base') ? statusOf(args.at(-1)) : null;
    // process-proof: every call the stub does not answer comes from the real repository, so only the question differs.
    return status === null ? spawnSync(program, args, options) : { status, stdout: '', stderr: '' };
  };
  const unanswered = (rev) => new RegExp(`could not read what HEAD and ${rev} have in common`, 'u');
  try {
    // The status git gives for a question it could not answer, such as a missing object.
    stubGitSpawn(ancestry(() => 128));
    assert.throws(() => changeBase(dir, {}), unanswered('refs/remotes/origin/main'), 'a question git could not answer is no licence to narrow the base');
    const stopped = await list();
    assert.deepEqual([stopped.status, stopped.stdout], [2, ''], 'so the command stops, rather than selecting against the pushed copy');
    assert.match(stopped.stderr, /could not read what HEAD and refs\/remotes\/origin\/main have in common, so no base was chosen/u);
    assert.throws(() => changeBase(dir, { base: 'refs/remotes/origin/main' }), unanswered('refs/remotes/origin/main'), 'nor does a named base fall back to a tip comparison');

    // The same failure with the pushed copy's own question answerable: a fallthrough would reach the copy and exit 0,
    // so only a run that keeps the two outcomes apart stops here.
    stubGitSpawn(ancestry((rev) => (rev === copy ? null : 128)));
    assert.throws(() => changeBase(dir, {}), unanswered('refs/remotes/origin/main'), 'a readable pushed copy answers no question about the integration ref');
    const halted = await list();
    assert.deepEqual([halted.status, halted.stdout], [2, ''], 'so the command stops there too');

    // And the reverse: the integration ref answers with no common ancestor, so the copy is next, and its own question fails.
    stubGitSpawn(ancestry((rev) => (rev === copy ? 128 : 1)));
    assert.throws(() => changeBase(dir, {}), unanswered('refs/remotes/origin/slice'), 'the copy git could not place is no base either');
    const unplaced = await list();
    assert.deepEqual([unplaced.status, unplaced.stdout], [2, ''], 'and the command stops rather than read the change against it');

    // And the one it gives when it sees no common ancestor, which a shallow checkout leaves for both refs.
    stubGitSpawn(ancestry(() => 1));
    assert.equal(changeBase(dir, {}), copy, 'the pushed copy is usable with no ancestry between them in view');
    const shallow = await list();
    assert.deepEqual([shallow.status, shallow.stdout], [0, 'test/fresh.test.mjs\n'], 'so the change against it is read, rather than no change at all');
  } finally {
    stubGitSpawn();
  }
  assert.equal((await list()).stdout, 'test/fresh.test.mjs\ntest/pushed.test.mjs\n', 'and with the ancestry readable again, the whole branch');

  // A ref whose commit object git cannot read, as a pruned object or an interrupted fetch leaves: the ref resolves, and
  // git refuses to peel it with 1 and nothing, exactly as it answers for a ref that is not there at all. Read as absence
  // it would hand the base to the readable pushed copy, and the run would omit the tests of the pushed change.
  const refs = [];
  for (const build of [
    () => ['commit-tree', '-m', 'unreadable', 'HEAD^{tree}'],
    ([commit]) => ['update-ref', 'refs/remotes/origin/main', commit],
  ]) {
    // process-proof: only git writes the commit object and the remote-tracking ref that the removal below breaks.
    refs.push(execFileSync('git', build(refs), { cwd: dir }).toString().trim());
  }
  const [unreadable] = refs;
  rmSync(path.join(dir, '.git/objects', unreadable.slice(0, 2), unreadable.slice(2)));
  assert.throws(() => changeBase(dir, {}), /could not read refs\/remotes\/origin\/main as a commit/u, 'a name that resolves and will not peel is no absent base');
  const pruned = await list();
  assert.deepEqual([pruned.status, pruned.stdout], [2, ''], 'so the command stops rather than select against the pushed copy');
  assert.match(pruned.stderr, /could not read refs\/remotes\/origin\/main as a commit, so no base was chosen/u);

  // Absence is the status git answers with, never the silence around it. A ref whose file holds no commit id is one git
  // itself ignores: it answers for that name exactly as it answers for a name it does not hold, in `rev-parse` and in
  // `show-ref --verify` alike, so the name holds nothing and the pushed copy is the base, as it is with no ref at all.
  // The repository is damaged, and the run names the commit it compared against.
  writeFileSync(path.join(dir, '.git/refs/remotes/origin/main'), 'not-a-commit-id\n');
  assert.equal(changeBase(dir, {}), copy, 'a ref git ignores holds nothing, as git answers for it');
  const ignored = await list();
  assert.deepEqual([ignored.status, ignored.stdout], [0, 'test/fresh.test.mjs\n'], 'so the change is read against the pushed copy');

  // Tracing writes a line to stderr for every call, the one that answers for a name git does not hold included, so a run
  // that took a quiet stderr for the proof of absence refused the comparison in the very state a person turns tracing on
  // to look into. The status is git's answer; the streams carry the value and the noise.
  rmSync(path.join(dir, '.git/refs/remotes/origin/main'));
  for (const variable of ['GIT_TRACE', 'GIT_TRACE2']) {
    process.env[variable] = '1';
    try {
      assert.equal(changeBase(dir, {}), copy, `${variable} leaves the absent base absent`);
    } finally {
      delete process.env[variable];
    }
  }

  // A read that never finished is the one that is no answer: runGit gives a stopped or refused call a null status, and
  // the reviewer's case of both probes exiting 128 is the other one. The ref is back, so the peel fails and the name
  // probe, the stubbed one, is reached.
  writeFileSync(path.join(dir, '.git/refs/remotes/origin/main'), 'not-a-commit-id\n');
  for (const status of [null, 128]) {
    const named = (program, args, options) => (args.includes('--verify') && args.at(-1) === 'refs/remotes/origin/main'
      ? { status, stdout: '', stderr: '' }
      // process-proof: every other call answers from the real repository, so only the name probe differs.
      : spawnSync(program, args, options));
    try {
      stubGitSpawn(named);
      assert.throws(() => changeBase(dir, {}), /could not read refs\/remotes\/origin\/main as a commit/u, `status ${status} is no proof of absence`);
      const unfinished = await list();
      assert.deepEqual([unfinished.status, unfinished.stdout], [2, ''], `and the command stops on status ${status}`);
    } finally {
      stubGitSpawn();
    }
  }

  // The limit of reading the status alone, as docs/hooks.md#push-first states it: every state git answers for that way
  // counts as a name holding nothing, including one it says nothing at all about, such as a ref file this session may
  // not read, where the base falls to the pushed copy. With `.git/refs` itself unreadable the repository is not found,
  // git answers otherwise, and the command refuses. Root reads every file, so it meets neither state.
  // The ref holds the fork point here, a commit that is really there, so that the mode is what the first case turns:
  // readable, that commit is the base; unreadable, the copy is. Pointed at anything git already reads as nothing, such
  // as the broken ref above, both modes would answer the same and the case would pin a state it never made.
  if (process.getuid?.() !== 0) {
    const refs = path.join(dir, '.git/refs');
    const integration = path.join(refs, 'remotes/origin/main');
    writeFileSync(integration, `${forked}\n`);
    assert.equal(changeBase(dir, {}), forked, 'readable, the integration ref is the base');
    chmodSync(integration, 0o000);
    try {
      assert.equal(changeBase(dir, {}), copy, 'a ref file git may not read holds nothing, as git answers for it');
    } finally {
      chmodSync(integration, 0o644);
    }
    chmodSync(refs, 0o000);
    try {
      assert.throws(() => changeBase(dir, {}), /could not read refs\/remotes\/origin\/main as a commit/u, 'while a refs folder it may not read leaves git no repository to answer for');
    } finally {
      chmodSync(refs, 0o755);
    }
  } else {
    t.diagnostic('root reads every file, so neither state is met');
  }
});

test('a base HEAD has more than one best common ancestor with is compared against as it is', (t) => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-criss-cross-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(path.join(dir, 'a.mjs'), '');
  for (const step of [['init', '-q', '-b', 'main'], ['add', '-A'], ['commit', '-q', '-m', 'root']]) {
    // process-proof: the commit the criss-cross is built on is git's own, and so are the trees it reuses.
    execFileSync('git', step, { cwd: dir });
  }
  // Two sides of a criss-cross merge: each merge commit has both single-parent commits as parents, in the other order,
  // so HEAD and the other ref share two best common ancestors and git refuses `diff --merge-base` between them.
  const made = [];
  for (const build of [
    () => ['rev-parse', 'HEAD'],
    ([root]) => ['commit-tree', '-p', root, '-m', 'a', `${root}^{tree}`],
    ([root]) => ['commit-tree', '-p', root, '-m', 'b', `${root}^{tree}`],
    ([root, a, b]) => ['commit-tree', '-p', a, '-p', b, '-m', 'ours', `${root}^{tree}`],
    ([root, a, b]) => ['commit-tree', '-p', b, '-p', a, '-m', 'theirs', `${root}^{tree}`],
    ([, , , ours]) => ['update-ref', 'refs/heads/main', ours],
    ([, , , , theirs]) => ['update-ref', 'refs/remotes/origin/other', theirs],
    () => ['merge-base', '--all', 'HEAD', 'refs/remotes/origin/other'],
  ]) {
    // process-proof: only git writes a merge commit, and only git says how many best ancestors two of them share.
    made.push(execFileSync('git', build(made), { cwd: dir }).toString().trim());
  }
  const [, , , , theirs] = made;
  assert.equal(made.at(-1).split('\n').length, 2, 'the fixture really leaves two best common ancestors');
  assert.equal(changeBase(dir, { base: 'refs/remotes/origin/other' }), theirs, 'the revision itself, not one of the two ancestors');
  assert.equal(changeBase(dir, { defaultBranch: 'other' }), theirs, 'and the same with no --base, where that ref is the default branch');
});

// A checkout of `files` with no git: the two calls touchedTests makes, answered from the texts.
function checkout(t, files) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-touched-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  }
  const calls = [];
  const git = (args) => {
    calls.push(args[0]);
    if (args[0] === 'ls-files') return { status: 0, stdout: Object.keys(files).join('\0') };
    const needles = args.filter((_, i) => args[i - 1] === '-e');
    const found = Object.keys(files).filter((file) => needles.some((needle) => files[file].includes(needle)));
    return { status: found.length ? 0 : 1, stdout: found.join('\0') };
  };
  return { calls, touched: (changed, options) => touchedTests(dir, changed, git, options), ranked: (changed) => rankedTests(dir, changed, git) };
}

test('a changed file with a short common name selects the tests that name it as a file, not those that hold the word', (t) => {
  const { calls, touched } = checkout(t, {
    'lib/call.mjs': '',
    'test/hook-call.mjs': 'export const hookCall = 1;\n',
    'test/word.test.mjs': "import { hookCall } from './hook-call.mjs';\n// a call of call\nconst call = hookCall; call('a call');\n",
    'test/import.test.mjs': "import { call } from '../lib/call.mjs';\n",
    'test/bare.test.mjs': "import { call } from '../lib/call';\n",
    'test/joined.test.mjs': "path.join(LIB, 'call.mjs');\n",
    'test/template.test.mjs': 'import(`${LIB}call.${kind}`);\n',
    'test/fixture.mjs': "import '../lib/call.mjs';\n",
    'test/through.test.mjs': "import './fixture.mjs';\n",
    'test/fixtures/uses.json': '{ "helper": "fixture.mjs" }\n',
  });
  assert.deepEqual(touched(['lib/call.mjs'], { nodeOnly: true }),
    ['bare', 'fixture', 'import', 'joined', 'template', 'through'].map((name) => `test/${name}${name === 'fixture' ? '' : '.test'}.mjs`), 'a test reaches the file through its fixture too');
  assert.deepEqual(calls, ['ls-files', 'grep', 'grep', 'grep'], 'one search a step of the chain: the file, its helpers, and the data file that names one');
  assert.ok(touched(['lib/call.mjs']).includes('test/through.test.mjs'), 'under a configured command too, whose runner can pass a helper with no test in it');
  assert.ok(!touched(['lib/call.mjs']).includes('test/fixtures/uses.json'), 'a data file that names the helper is no test');
  const data = checkout(t, { 'lib/order.mjs': '', 'test/make-order.mjs': "import '../lib/order.mjs';\n", 'test/fixtures/cases.json': '["make-order.mjs"]\n', 'test/cases.test.mjs': "read('fixtures/cases.json');\n" });
  for (const nodeOnly of [true, false]) assert.deepEqual(data.touched(['lib/order.mjs'], { nodeOnly }), ['test/cases.test.mjs', 'test/make-order.mjs'], 'through a data file, which is never run');
  const view = checkout(t, { 'lib/order.mjs': '', 'test/fixtures/view.test.jsx': "import '../../lib/order.mjs';\n", 'test/view.test.mjs': "read('fixtures/view.test.jsx');\n" });
  assert.deepEqual(view.touched(['lib/order.mjs'], { nodeOnly: true }), ['test/view.test.mjs'], 'through a fixture named like a test that node does not load');
  const python = checkout(t, { 'app/models.py': '', 'tests/factories.py': 'from app.models import Order\n', 'tests/test_order.py': 'from factories import order\n' });
  assert.deepEqual(python.touched(['app/models.py']), ['tests/factories.py', 'tests/test_order.py'], 'a helper in any language');
});

test('non-code plugin paths select full and package-relative consumers, not longer or unrelated names', (t) => {
  const paths = [
    'agents-src/coordination/orchestrator.md',
    'agents/orchestrator.md',
    'codex/agents/aidrian-orchestrator.toml',
    'guides/deep/usage.txt',
  ];
  const files = { 'plugins/sample/package.json': '{}' };
  for (const [i, relative] of paths.entries()) {
    const full = `plugins/sample/${relative}`;
    files[full] = '';
    files[`test/full-${i}.test.mjs`] = `read('../${full}');`;
    files[`test/relative-${i}.test.mjs`] = `read('${relative}');`;
    files[`test/long-${i}.test.mjs`] = `read('${relative}.bak'); read('${full}-old'); read('${relative}_copy'); read('${full}2');`;
    files[`test/other-${i}.test.mjs`] = `read('elsewhere/${path.posix.basename(relative)}');`;
    files[`test/prefix-${i}.test.mjs`] = `read('not${relative}'); read('not${full}');`;
    files[`test/package-${i}.test.mjs`] = `read('plugins/other/${relative}'); read('../plugins/other/${relative}');`;
    files[`plugins/sample/test/nested-${i}.test.mjs`] = `read('${relative}');`;
  }
  const { touched } = checkout(t, files);
  for (const [i, relative] of paths.entries()) {
    assert.deepEqual(touched([`plugins/sample/${relative}`], { nodeOnly: true }),
      [`test/full-${i}.test.mjs`, `test/relative-${i}.test.mjs`], relative);
  }
});

test('the actual orchestrator source selects the plan command consumer', () => {
  // process-proof: the real checkout and git prefilter must find the existing plan consumer without changing an agent.
  const selected = touchedTests(path.resolve(import.meta.dirname, '..'), ['plugins/aidrian/agents-src/coordination/orchestrator.md'], undefined, { nodeOnly: true });
  assert.ok(selected.includes('test/plan-cli.test.mjs'), 'the plan command test reads the package-relative source path');
});

test('non-code package paths keep dot-relative and fixture basename consumers without admitting qualified suffixes', t => {
  const { touched } = checkout(t, {
    'plugins/sample/package.json': '{}',
    'plugins/sample/guides/deep/usage.txt': '',
    'plugins/sample/test/fixtures/state.txt': '',
    'test/dot.test.mjs': "read('./guides/deep/usage.txt');",
    'test/full.test.mjs': "read('../plugins/sample/guides/deep/usage.txt');",
    'test/fixture.test.mjs': "read('fixtures/state.txt');",
    'test/bare-fixture.test.mjs': "read('state.txt');",
    'test/wrong.test.mjs': "read('plugins/other/./guides/deep/usage.txt'); read('not./guides/deep/usage.txt'); read('../guides/deep/usage.txt');",
    'test/long-fixture.test.mjs': "read('fixtures/notstate.txt'); read('fixtures/state.txt.bak');",
  });
  assert.deepEqual({
    relative: touched(['plugins/sample/guides/deep/usage.txt'], { nodeOnly: true }),
    fixture: touched(['plugins/sample/test/fixtures/state.txt'], { nodeOnly: true }),
  }, {
    relative: ['test/dot.test.mjs', 'test/full.test.mjs'],
    fixture: ['test/bare-fixture.test.mjs', 'test/fixture.test.mjs'],
  });
});

test('non-code plugin boundaries reject Unicode component prefixes and filename continuations', t => {
  const full = 'plugins/sample/guides/deep/usage.txt';
  const relative = 'guides/deep/usage.txt';
  const files = {
    'plugins/sample/package.json': '{}', [full]: '',
    'test/expected.test.mjs': `read('../${full}'); read('${relative}');`,
  };
  // Letters (BMP and astral), combining marks, numbers, connector punctuation and join controls are word constituents.
  for (const [i, word] of ['pré', 'é', 'e\u0301', '\u0301', '文', '𐐀', '١', '＿', '\u200c', '\u200d', '-', '_', '.'].entries()) {
    files[`test/prefix-${i}.test.mjs`] = `read('${word}${full}'); read('${word}${relative}'); read('${word}./${relative}');`;
    files[`test/suffix-${i}.test.mjs`] = `read('${full}${word}'); read('${relative}${word}');`;
  }
  const { touched } = checkout(t, files);
  assert.deepEqual(touched([full], { nodeOnly: true }), ['test/expected.test.mjs']);
});

test('a limit keeps the tests closest to the change, and always the ones it edits or a rule adds', (t) => {
  const { ranked } = checkout(t, {
    'lib/call.mjs': '',
    'test/a.test.mjs': "import '../lib/call.mjs';\n",
    'test/caller.test.mjs': "import '../lib/call.mjs';\n",
    'test/call-args.test.mjs': "import '../lib/call.mjs';\n",
    'test/helper.mjs': "import '../lib/call.mjs';\n",
    'test/call-setup.mjs': "import '../lib/call.mjs';\n",
    'test/aa.test.mjs': "import './helper.mjs';\n",
    'test/z.test.mjs': '',
  });
  const ranks = ranked(['lib/call.mjs', 'test/z.test.mjs']);
  assert.deepEqual(Object.fromEntries(ranks), { 'test/z.test.mjs': 0, 'test/call-args.test.mjs': 1, 'test/a.test.mjs': 2, 'test/caller.test.mjs': 2, 'test/aa.test.mjs': 3, 'test/call-setup.mjs': 1, 'test/helper.mjs': 2 });
  const kept = (limit, also = []) => closestTests(ranks, also, limit);
  const others = ['test/call-setup.mjs', 'test/helper.mjs'];
  assert.deepEqual(kept(2), { tests: ['test/call-args.test.mjs', ...others, 'test/z.test.mjs'], total: 7, left: ['test/a.test.mjs', 'test/aa.test.mjs', 'test/caller.test.mjs'] }, 'a file not named as a test runs and takes no place');
  assert.deepEqual(kept(3).tests, ['test/a.test.mjs', 'test/call-args.test.mjs', ...others, 'test/z.test.mjs']);
  // What it held back, by name, is what the run must print: the selection and `left` together are every file the change
  // touched, so a reader of a capped run sees the ones it never exercised instead of counting them.
  for (const limit of [1, 2, 3, 6]) {
    assert.deepEqual([...kept(limit).tests, ...kept(limit).left].sort(), [...ranks.keys()].sort(), `limit ${limit}: the two lists are the whole change`);
    assert.deepEqual(kept(limit).left.filter((file) => ranks.get(file) === 0), [], `limit ${limit}: a file the change edits is never among them`);
  }
  assert.deepEqual(kept(1, ['test/aa.test.mjs', 'test/rule.test.mjs']), { tests: ['test/aa.test.mjs', ...others, 'test/rule.test.mjs', 'test/z.test.mjs'], total: 8, left: ['test/a.test.mjs', 'test/call-args.test.mjs', 'test/caller.test.mjs'] }, 'past the limit too');
  assert.deepEqual(closestTests(ranked(['test/helper.mjs']), [], 1), { tests: ['test/aa.test.mjs', 'test/helper.mjs'], total: 2, left: [] }, 'an edited helper brings a test that uses it');
  for (const limit of [0, 7, 50]) assert.deepEqual([kept(limit).tests.length, kept(limit).left], [7, []], `limit ${limit}`);
  const python = checkout(t, { 'app/models.py': '', 'tests/factories.py': 'from app.models import Order\n', 'tests/test_support.py': 'from app.models import User\n', 'tests/test_order.py': 'from factories import order\nfrom test_support import user\n' }).ranked(['app/models.py']);
  assert.deepEqual(closestTests(python, [], 1), { tests: ['tests/factories.py', 'tests/test_order.py', 'tests/test_support.py'], total: 3, left: [] }, 'a suite named otherwise has no limit');
  // Jest finds `.jsx` and `.tsx` by its own names, so those count; Node's three names and its bare `test` are the only
  // ones it finds, and it loads no React file, so `cart-test.tsx` is a helper that must take no test's place.
  const NAMES = ['__tests__/panel.tsx', '__tests__/stock.js', 'test/a-test.mjs', 'test/a.spec.ts', 'test/a_test.js', 'test/cart.test.tsx', 'test/panel.spec.jsx', 'test/test-a.mjs', 'test/test.mjs'];
  assert.deepEqual(closestTests(new Map(NAMES.map((file) => [file, 2])), [], 1), { tests: [NAMES[0]], total: 9, left: NAMES.slice(1) }, 'each name Node or Jest finds counts, a React one of Jest\u2019s names too');
  const helpers = ['test/a-spec.mjs', 'test/a_spec.mjs', 'test/cart-test.tsx', 'test/cart_test.jsx', 'test/contest.mjs', 'test/latest.js', 'test/setup.mjs', 'test/test-cart.tsx', 'test/testing.js'];
  assert.deepEqual(closestTests(new Map(helpers.map((file) => [file, 2])), [], 1).tests, helpers, 'and no other, including a React file named by one of Node\u2019s names, which no runner finds');
  // `keep` orders and holds back; it never adds. A path the base left out of the change, such as a file one commit
  // edited and a later one restored, stays out however the comparison against the pushed copy ranked it.
  const outside = closestTests(ranks, [], 1, ['test/a.test.mjs', 'test/restored.test.mjs']);
  assert.ok(!outside.tests.includes('test/restored.test.mjs'), 'a kept path outside the change is no part of the selection');
  assert.deepEqual([outside.tests.includes('test/a.test.mjs'), outside.total], [true, 7], 'while a kept path inside it runs past the limit, and the total counts the change alone');
});

test('a name is matched as each language writes it', () => {
  const names = (file, text) => patternsOf(file).some((pattern) => new RegExp(pattern, 'u').test(text));
  for (const [file, text] of [
    ['app/models.py', 'from app.models import User'], ['app/models.py', 'import models'], ['src/parser.rs', 'use crate::parser::parse;'],
    ['src/Order.java', 'new Order(1)'], ['lib/order.rb', "require_relative '../lib/order'"], ['src/useAuth.ts', "import { useAuth } from '../src'"],
    ['src/Button.tsx', "jest.mock('../src/Button')"], ['src/page.ts', "import page from './page.js'"], ['src/hosts/index.ts', "from '../src/hosts/index'"],
    ['scripts/sync.sh', 'sh scripts/sync.sh --all'], ['test/fixtures/a.json', "read('a.json')"], ['test/fixtures/notes.md', 'node run.mjs notes.md'],
    ['lib/database.js', "import { db } from '#database'"], ['src/worker.ts', "import('../src/worker?worker')"], ['bin/server.js', "execSync('node bin/server --port 0')"],
    ...["import { v } from '@database'", "from '~database'"].map((text) => ['src/database.js', text]),
    ...['execSync(`node ${bin}/server --port 0`)', 'node bin/server; test $? = 0', 'node bin/server|cat', '(node bin/server)'].map((text) => ['bin/server.js', text]),
  ]) assert.ok(names(file, text), `${file} in ${text}`);
  for (const [file, text] of [
    ['app/models.py', 'supermodels = 1'], ['src/Order.java', 'new OrderLine(1)'], ['src/useAuth.ts', 'reuseAuthor()'], ['src/page.ts', 'the page; homepage.js'],
    ['src/page.ts', "from './page-title'"], ['src/page.ts', 'a page of # page'], ['src/page.ts', 'src/page-title'], ['src/page.ts', 'src/pages'], ['lib/call.mjs', "from './hook-call.mjs'"],
  ]) assert.ok(!names(file, text), `${file} not in ${text}`);
});

test('a search git could not finish stops the command, and never reads as no test', (t) => {
  const { touched } = checkout(t, { 'lib/call.mjs': '' });
  assert.deepEqual(touched(['lib/call.mjs']), []);
  for (const failing of ['ls-files', 'grep']) {
    assert.throws(() => touchedTests('/', ['lib/call.mjs'], (args) => (args[0] === failing ? { status: null, stdout: '' } : { status: 0, stdout: '' })), /git could not/u);
  }
});

test('a piped run that states a nonzero exit is no pass, and a stated zero proves nothing', () => {
  const status = (output, more) => checkRows({ command: 'aidrian test changed 2>&1 | tail -5', cwd: '/', output, exitZero: true, tree: () => ({ tree: 't', trackedTree: 't' }), ...more })[0].status;
  assert.equal(status('ℹ pass 1\nℹ fail 0\naidrian test changed: exit 1\n'), 'failed');
  assert.equal(status('ℹ pass 1\nℹ fail 0\naidrian test changed: exit 0\n'), 'passed');
  assert.equal(status('aidrian test changed: exit 0\nℹ pass 1\nℹ fail 0\naidrian test changed: exit 1\n'), 'failed', 'the last one counts');
  assert.equal(status('aidrian test changed: exit 0\n'), 'unjudged');
  assert.equal(status('ℹ pass 1\nℹ fail 0\naidrian test changed: exit 1\n', { command: 'aidrian test changed' }), 'passed', 'the host saw the real status');
  // Codex tells no exit status: a run that printed no counts still failed by its own last line.
  for (const [command, own] of [['aidrian test changed', 'changed'], ['aidrian test run -- npm test', 'run']]) {
    assert.equal(status(`aidrian test ${own}: exit 1\n`, { command, exitZero: undefined }), 'failed', `${command} with no counts`);
  }
  const rows = checkRows({ command: 'npm test; aidrian test run -- npm test', cwd: '/', output: 'ℹ pass 1\nℹ fail 0\naidrian test run: exit 1\n', exitZero: undefined, tree: () => ({ tree: 't', trackedTree: 't' }) });
  assert.deepEqual(rows.map((row) => row.status), ['unjudged', 'failed'], 'the end line is the wrapper row\'s, not its sibling\'s');
});
