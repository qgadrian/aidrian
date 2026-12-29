// scripts/mutate.mjs: a mutation that reports a verdict only when it really changed the file, and whose check is the
// repository's own runner, which refuses a name filter that selected no case (test/run-tests.test.mjs holds that half).
// Temporary repositories are made with `git init` under mkdtemp; no test sets GIT_DIR.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

const SCRIPT = path.resolve(import.meta.dirname, '../scripts/mutate.mjs');
const NEEDLE = 'the guard refuses';
// The source under mutation: the needle three times, and one sentence whose words wrap across two lines.
const SOURCE = [
  `export const first = '${NEEDLE} a run of its own';`,
  `export const second = '${NEEDLE} an empty selection';`,
  `export const third = '${NEEDLE} an empty edit';`,
  '// A sentence that wraps',
  '// across two lines of this file.',
  '',
].join('\n');
// The check: it passes while the needle is in the file, and writes what it saw of the needle beside it.
const CHECK = [
  "import { readFileSync, writeFileSync } from 'node:fs';",
  "const text = readFileSync('src/app.mjs', 'utf8');",
  `const seen = text.split(${JSON.stringify(NEEDLE)}).length - 1;`,
  "writeFileSync('seen.txt', String(seen));",
  'process.exit(seen ? 0 : 1);',
  '',
].join('\n');

// A repository holding the source and the check, both committed, so the tree starts clean.
function repo(t) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-mutate-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => {
    const ran = spawnSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' });
    if (ran.status !== 0) throw new Error(ran.stderr);
    return ran.stdout.trim();
  };
  mkdirSync(path.join(dir, 'src'));
  writeFileSync(path.join(dir, 'src/app.mjs'), SOURCE);
  writeFileSync(path.join(dir, 'check.mjs'), CHECK);
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 'Tester');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  return { dir, git, source: () => readFileSync(path.join(dir, 'src/app.mjs'), 'utf8') };
}

// The script run in `dir`, with the check it is given after `--`.
const mutate = (dir, args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: dir, encoding: 'utf8' });
const CHECKS_SOURCE = ['--', process.execPath, 'check.mjs'];

test('a mutation that changed the file and a check that failed is the one result that proves the case', (t) => {
  const { dir, source } = repo(t);
  const before = source();
  // process-proof: only a real run shows that the check ran on the mutated file and the file came back after it.
  const ran = mutate(dir, ['--file', 'src/app.mjs', '--from', NEEDLE, ...CHECKS_SOURCE]);
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
  assert.match(ran.stderr, /^mutate: replaced 3 occurrences in src\/app\.mjs, none left$/mu, 'every occurrence goes, so none is left to keep the behaviour alive');
  assert.match(ran.stderr, /^mutate: the check exited 1; the check failed with the mutation in place, so it holds the behaviour the mutation took away$/mu);
  assert.equal(readFileSync(path.join(dir, 'seen.txt'), 'utf8'), '0', 'the check saw the file with every occurrence gone');
  assert.equal(source(), before, 'the file is restored from the commit');
});

test('a mutation the check does not read leaves the case unproven, and says so rather than passing', (t) => {
  const { dir, source } = repo(t);
  const before = source();
  // process-proof: the check's own exit status is what the verdict reads, which only running it can give.
  const ran = mutate(dir, ['--file', 'src/app.mjs', '--from', 'a run of its own', '--to', 'a run', ...CHECKS_SOURCE]);
  assert.equal(ran.status, 1, ran.stdout + ran.stderr);
  assert.match(ran.stderr, /^mutate: replaced 1 occurrence in src\/app\.mjs, none left$/mu);
  assert.match(ran.stderr, /^mutate: the check exited 0; the check did not fail with the mutation in place, so it holds nothing the mutation took away$/mu);
  assert.equal(source(), before);
});

test('a mutation that changes nothing reports no verdict at all, and names which of the empty edits it was', (t) => {
  const { dir, source } = repo(t);
  const before = source();
  for (const [args, says] of [
    // A literal whose sentence wraps across lines, which is how a no-op mutation most often reads. The comment marker
    // each wrapped line starts with belongs to the wrap, not to the sentence, so it is no reason to miss the words.
    [['--file', 'src/app.mjs', '--from', 'A sentence that wraps across two lines'], /^mutate: src\/app\.mjs holds no occurrence of the literal, though it holds those words with a line break among them: a literal matches the file's own line breaks, so take it from the file\. Nothing was mutated and nothing ran$/mu],
    // A literal the file does not hold in any shape.
    [['--file', 'src/app.mjs', '--from', 'no such words at all'], /^mutate: src\/app\.mjs holds no occurrence of the literal\. Nothing was mutated and nothing ran$/mu],
    // A replacement that leaves the text as it was.
    [['--file', 'src/app.mjs', '--from', NEEDLE, '--to', NEEDLE], /^mutate: replacing the literal in src\/app\.mjs leaves the file as it was, so nothing would be mutated\. Nothing was mutated and nothing ran$/mu],
    // A file that cannot be read says which read failed, and never that the case passed.
    [['--file', 'src/nothing.mjs', '--from', NEEDLE], /^mutate: src\/nothing\.mjs could not be read \(ENOENT\)\. Nothing was mutated and nothing ran$/mu],
    // An option given twice: which of the two files it would have mutated is no run's to rely on.
    [['--file', 'src/app.mjs', '--file', 'src/nothing.mjs', '--from', NEEDLE], /^mutate: --file given more than once, so which of them decides is this reader's to pick and no run's to rely on\. Nothing was mutated and nothing ran$/mu],
  ]) {
    // process-proof: only the whole script shows that the check never ran, which is what its own file not being there says.
    const ran = mutate(dir, [...args, ...CHECKS_SOURCE]);
    assert.equal(ran.status, 2, `${args.join(' ')}: ${ran.stdout}${ran.stderr}`);
    assert.match(ran.stderr, says, args.join(' '));
    assert.doesNotMatch(ran.stderr, /the check (exited|was ended|could not start)/u, 'no verdict about a check that never ran');
    assert.equal(source(), before, args.join(' '));
    assert.equal(spawnSync('test', ['-e', path.join(dir, 'seen.txt')]).status, 1, 'the check wrote nothing, because it never ran');
  }
});

test('a working tree with uncommitted changes is refused before anything is mutated', (t) => {
  const { dir, source } = repo(t);
  writeFileSync(path.join(dir, 'src/other.mjs'), 'export const other = 1;\n');
  const before = source();
  // process-proof: the refusal reads git's own view of the tree, which only a real repository has.
  const ran = mutate(dir, ['--file', 'src/app.mjs', '--from', NEEDLE, ...CHECKS_SOURCE]);
  assert.equal(ran.status, 2, ran.stdout + ran.stderr);
  assert.match(ran.stderr, /^mutate: the working tree holds uncommitted changes, which a restore would take along with the mutation: commit the fix first, by docs\/test-practice\.md, Keep the evidence of a run\. Nothing was mutated and nothing ran$/mu);
  assert.equal(source(), before);
});

test('a check that is a bare filtered `node --test` is refused, since such a run reports a pass about no case', (t) => {
  const { dir, source } = repo(t);
  const before = source();
  const refused = /^mutate: the check is a bare `node --test` with a name filter, which reports a pass when the filter selected no test case: run it as `node scripts\/run-tests\.mjs --test-name-pattern \.\.\.`, which refuses an empty selection\. Nothing was mutated and nothing ran$/mu;
  for (const [command, refuses] of [
    [[process.execPath, '--test', '--test-name-pattern', 'a case', 'src/app.mjs'], true],
    [[process.execPath, '--test', '--test_name_pattern=a case', 'src/app.mjs'], true],
    // A run with no filter reports every case of the file it ran, and the repository's own runner refuses an empty
    // selection itself, so whatever either of these two answers, neither is the hole this refuses.
    [[process.execPath, '--test', 'src/app.mjs'], false],
    [[process.execPath, 'scripts/run-tests.mjs', '--test-name-pattern', 'a case', 'src/app.mjs'], false],
  ]) {
    // process-proof: only the script shows which check it agrees to run at all.
    const ran = mutate(dir, ['--file', 'src/app.mjs', '--from', NEEDLE, '--', ...command]);
    assert.equal(refused.test(ran.stderr), refuses, `${command.join(' ')}: ${ran.stdout}${ran.stderr}`);
    assert.equal(ran.status === 2, refuses, `${command.join(' ')}: ${ran.stdout}${ran.stderr}`);
    assert.equal(source(), before, command.join(' '));
  }
});
