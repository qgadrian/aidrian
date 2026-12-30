// scripts/mutate.mjs: a mutation that reports a verdict only when it really changed the file, and whose check is the
// repository's own runner, which refuses a name filter that selected no case (test/run-tests.test.mjs holds that half).
// The script is a command line that reports by its exit status, so every case here runs it as one, and each case takes
// one temporary repository, made with `git init` under mkdtemp; no test sets GIT_DIR.
import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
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
  "export const flag = '--file';",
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

// A source longer than one read of the file: the command reads an open file in chunks until a read answers with
// nothing, so a file of several chunks is what shows that it joins them in order and leaves none out.
// Accepted residual: a short read with more bytes behind it has no case here. A read of a regular file answers short
// only at its end, so staging one would take a file whose reads this repository's platforms do not give — a pipe or a
// character device, which no mutation is of, and which bring their own blocking. The loop ends on a read of nothing
// for that reason rather than on a short one, and this case covers every chunk boundary a file has.
const LONG = [`export const first = '${NEEDLE} a run of its own';`, `export const padding = '${'x'.repeat(150_000)}';`, ''].join('\n');

// A repository holding the source and the check, both committed, so the tree starts clean.
function repo(t) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'aidrian-mutate-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, 'src'));
  mkdirSync(path.join(dir, 'scripts'));
  writeFileSync(path.join(dir, 'src/app.mjs'), SOURCE);
  writeFileSync(path.join(dir, 'check.mjs'), CHECK);
  // A runner that refused to judge itself, as one whose name filter selected no case does: it fails with no case of
  // its own failing. And a stand-in for the repository's own runner, which this command takes at its word.
  writeFileSync(path.join(dir, 'refuses.mjs'), "process.stderr.write('the name filter selected no test case\\n');\nprocess.exit(1);\n");
  writeFileSync(path.join(dir, 'scripts/run-tests.mjs'), 'process.exit(0);\n');
  // A check that passes and, while it runs, gives the target a second path holding its bytes.
  writeFileSync(path.join(dir, 'links.mjs'), "import { linkSync } from 'node:fs';\nlinkSync('src/app.mjs', 'src/copy.mjs');\nprocess.exit(0);\n");
  // Checks that pass and, while they run, take the target away or move the folder on the way to it behind a link.
  writeFileSync(path.join(dir, 'removes.mjs'), "import { rmSync } from 'node:fs';\nrmSync('src/app.mjs');\nprocess.exit(0);\n");
  writeFileSync(path.join(dir, 'swaps.mjs'), "import { renameSync, symlinkSync } from 'node:fs';\nrenameSync('src', 'elsewhere');\nsymlinkSync('elsewhere', 'src');\nprocess.exit(0);\n");
  // A check that takes the target's write permission away between the write and the restore, so the file cannot be put
  // back: it passes first, like any check that has to, and fails once the mutation is in place.
  writeFileSync(path.join(dir, 'locks.mjs'), ["import { chmodSync, readFileSync } from 'node:fs';", `const held = readFileSync('src/app.mjs', 'utf8').includes(${JSON.stringify(NEEDLE)});`, "if (!held) chmodSync('src/app.mjs', 0o400);", 'process.exit(held ? 0 : 1);', ''].join('\n'));
  // A check that changes the target's mode while it is the run's first check, touching no byte: git reports nothing
  // but the execute bit, so the tree stays clean and only the run's own read of the mode sees it.
  // It stays readable and writable by its owner and executable by nobody, so the handle still opens and git still sees
  // the mode it tracks; the case sets 0600 first, so the pair the run names is the same on every machine's umask.
  writeFileSync(path.join(dir, 'remodes.mjs'), ["import { chmodSync, readFileSync } from 'node:fs';", `const held = readFileSync('src/app.mjs', 'utf8').includes(${JSON.stringify(NEEDLE)});`, "if (held) chmodSync('src/app.mjs', 0o640);", 'process.exit(0);', ''].join('\n'));
  // Checks that stand for a second agent writing in this worktree while the mutation run holds it. `edits.mjs` and
  // `writes.mjs` pass, as the run's first check has to, and write while they do: one into the target, one beside it.
  writeFileSync(path.join(dir, 'edits.mjs'), "import { appendFileSync } from 'node:fs';\nappendFileSync('src/app.mjs', 'export const live = 1;\\n');\nprocess.exit(0);\n");
  writeFileSync(path.join(dir, 'writes.mjs'), "import { writeFileSync } from 'node:fs';\nwriteFileSync('src/live.mjs', 'export const live = 1;\\n');\nprocess.exit(0);\n");
  // Checks that write once the mutation is in place, and fail there as the run's second check is meant to: one commits
  // the mutated file, so HEAD holds the mutation a checkout would bring back; one puts its own text in the target.
  writeFileSync(path.join(dir, 'commits.mjs'), ["import { execFileSync } from 'node:child_process';", "import { readFileSync } from 'node:fs';", `const held = readFileSync('src/app.mjs', 'utf8').includes(${JSON.stringify(NEEDLE)});`, "if (!held) execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'user.email=t@example.com', '-c', 'user.name=Tester', 'commit', '-q', '-am', 'theirs']);", 'process.exit(held ? 0 : 1);', ''].join('\n'));
  // A check that hides its write from `git status`, as a path marked assume-unchanged is hidden: the tree reads clean
  // and only the target's own bytes say that it moved.
  writeFileSync(path.join(dir, 'hides.mjs'), ["import { execFileSync } from 'node:child_process';", "import { appendFileSync } from 'node:fs';", "execFileSync('git', ['update-index', '--assume-unchanged', 'src/app.mjs']);", "appendFileSync('src/app.mjs', 'export const live = 1;\\n');", 'process.exit(0);', ''].join('\n'));
  // Checks that leave the mutation's bytes reachable through the target's path while the path is no longer the file:
  // one moves the file away and leaves a link to it, one gives it a second name. A write through either lands where
  // this run never read.
  writeFileSync(path.join(dir, 'relinks.mjs'), ["import { readFileSync, renameSync, symlinkSync } from 'node:fs';", `const held = readFileSync('src/app.mjs', 'utf8').includes(${JSON.stringify(NEEDLE)});`, "if (!held) { renameSync('src/app.mjs', 'moved.mjs'); symlinkSync('../moved.mjs', 'src/app.mjs'); }", 'process.exit(held ? 0 : 1);', ''].join('\n'));
  writeFileSync(path.join(dir, 'twins.mjs'), ["import { linkSync, readFileSync } from 'node:fs';", `const held = readFileSync('src/app.mjs', 'utf8').includes(${JSON.stringify(NEEDLE)});`, "if (!held) linkSync('src/app.mjs', 'src/copy.mjs');", 'process.exit(held ? 0 : 1);', ''].join('\n'));
  // A check that puts another regular file holding the source's own bytes at the target's name: two names that resolve
  // to equal paths and hold equal bytes, and only a device and an inode tell the files apart.
  writeFileSync(path.join(dir, 'replaces.mjs'), ["import { readFileSync, renameSync, writeFileSync } from 'node:fs';", `const held = readFileSync('src/app.mjs', 'utf8').includes(${JSON.stringify(NEEDLE)});`, `if (!held) { writeFileSync('src/fresh.mjs', ${JSON.stringify(SOURCE)}); renameSync('src/fresh.mjs', 'src/app.mjs'); }`, 'process.exit(held ? 0 : 1);', ''].join('\n'));
  // `swaps.mjs` once the mutation is in place: the folder on the way to the target becomes a link to where it went, so
  // a stat of the name answers for this very file, under a path that is not the tracked one.
  writeFileSync(path.join(dir, 'swaps-after.mjs'), ["import { readFileSync, renameSync, symlinkSync } from 'node:fs';", `const held = readFileSync('src/app.mjs', 'utf8').includes(${JSON.stringify(NEEDLE)});`, "if (!held) { renameSync('src', 'elsewhere'); symlinkSync('elsewhere', 'src'); }", 'process.exit(held ? 0 : 1);', ''].join('\n'));
  // The same swap, made by a check that passes, so it lands before the write: the name, the bytes and the resolved
  // path are all as they were, and the file behind them is another file.
  writeFileSync(path.join(dir, 'swapped.mjs'), ["import { renameSync, writeFileSync } from 'node:fs';", `writeFileSync('src/fresh.mjs', ${JSON.stringify(SOURCE)});`, "renameSync('src/fresh.mjs', 'src/app.mjs');", 'process.exit(0);', ''].join('\n'));
  writeFileSync(path.join(dir, 'takes.mjs'), ["import { readFileSync, writeFileSync } from 'node:fs';", `const held = readFileSync('src/app.mjs', 'utf8').includes(${JSON.stringify(NEEDLE)});`, "if (!held) writeFileSync('src/app.mjs', 'export const theirs = 1;\\n');", 'process.exit(held ? 0 : 1);', ''].join('\n'));
  // The long source, and a check that reads it: the same shape as `check.mjs`, over the file of several chunks.
  writeFileSync(path.join(dir, 'src/long.mjs'), LONG);
  writeFileSync(path.join(dir, 'reads-long.mjs'), ["import { readFileSync } from 'node:fs';", `const seen = readFileSync('src/long.mjs', 'utf8').includes(${JSON.stringify(NEEDLE)});`, 'process.exit(seen ? 0 : 1);', ''].join('\n'));
  // A committed symlink, and a file git is told to ignore: neither is a path a checkout of HEAD brings back as text.
  symlinkSync('src/app.mjs', path.join(dir, 'link.mjs'));
  // Two tracked paths holding one file's bytes: a write through either changes both, while a checkout replaces one.
  writeFileSync(path.join(dir, 'src/twin.mjs'), SOURCE);
  linkSync(path.join(dir, 'src/twin.mjs'), path.join(dir, 'src/twinned.mjs'));
  writeFileSync(path.join(dir, 'ignored.txt'), `${NEEDLE}\n`);
  // A tracked file whose bytes are no UTF-8 text: writing its text back would not write its bytes.
  writeFileSync(path.join(dir, 'src/bytes.mjs'), Buffer.from([0x2f, 0x2f, 0x20, 0xff, 0x0a]));
  // An ignored file whose own name holds a `*`: as a pathspec it would match the tracked file beside it, and the file
  // written and the file checked out would be two different ones.
  writeFileSync(path.join(dir, 'src/ap*.mjs'), `${NEEDLE}\n`);
  // What the check writes is git-ignored, as a run's own log is: `git status --porcelain` lists no ignored file, so a
  // check that wrote one leaves the tree as clean as it found it and the next mutation of the case can start.
  writeFileSync(path.join(dir, '.gitignore'), 'seen.txt\nignored.txt\nsrc/ap\\*.mjs\n');
  for (const args of [['init', '-q', '-b', 'main'], ['add', '-A'], ['commit', '-q', '-m', 'base']]) {
    // process-proof: the script asks git itself whether the tree is clean and restores the file from the commit, so the fixture is a real repository with a real commit; three calls a case build it.
    const ran = spawnSync('git', ['-c', 'commit.gpgsign=false', '-c', 'user.email=t@example.com', '-c', 'user.name=Tester', ...args], { cwd: dir, encoding: 'utf8' });
    if (ran.status !== 0) throw new Error(ran.stderr);
  }
  return { dir, source: () => readFileSync(path.join(dir, 'src/app.mjs'), 'utf8') };
}

// The script run in `dir`, with the check it is given after `--`.
// process-proof: the script reports by its exit status, 0, 1 or 2, and restores the file as it ends, which no call inside this process can show.
const mutate = (dir, args, more = {}) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '', ...more } });
const CHECKS_SOURCE = ['--', process.execPath, 'check.mjs'];

test('a mutation that changed the file and a check that failed is the one result that proves the case', (t) => {
  // process-proof: only a real repository shows the file coming back from its commit after the check ran on the mutation.
  const { dir, source } = repo(t);
  const before = source();
  for (const [args, status, verdict, seen] of [
    // Every occurrence goes, so none is left behind to keep the behaviour alive, which is what the check reads.
    [['--from', NEEDLE], 0, /^mutate: replaced 3 occurrences in src\/app\.mjs, none left\nmutate: the check exited 1; the check passed before the mutation and failed with it in place, so it holds the behaviour the mutation took away$/mu, '0'],
    // A mutation the check does not read: the check passes with the fix taken away, so the case pins nothing.
    [['--from', 'a run of its own', '--to', 'a run'], 1, /^mutate: replaced 1 occurrence in src\/app\.mjs, none left\nmutate: the check exited 0; the check did not fail with the mutation in place, so it holds nothing the mutation took away$/mu, '3'],
    // A literal that is itself one of this command's option names: it is the value it was given as, and taking an
    // option out of a line is an ordinary mutation.
    [['--from', '--file', '--to', '--path'], 1, /^mutate: replaced 1 occurrence in src\/app\.mjs, none left$/mu, '3'],
  ]) {
    // process-proof: the verdict is the check's own exit status, which only running it as a command gives.
    const ran = mutate(dir, ['--file', 'src/app.mjs', ...args, ...CHECKS_SOURCE]);
    assert.equal(ran.status, status, `${args.join(' ')}: ${ran.stdout}${ran.stderr}`);
    assert.match(ran.stderr, verdict, args.join(' '));
    assert.equal(readFileSync(path.join(dir, 'seen.txt'), 'utf8'), seen, 'what the check saw of the needle while it ran');
    assert.equal(source(), before, 'the file is restored from the commit');
  }
});

test('a target given by its absolute path, and one a checkout filter rewrites, mutate and restore like any other', (t) => {
  // process-proof: git's own filter decides what a checkout of this path puts on disk, which only a real checkout has.
  const { dir, source } = repo(t);
  const before = source();
  for (const [file, attributes] of [[path.join(dir, 'src/app.mjs'), null], ['src/app.mjs', '* text=auto eol=crlf']]) {
    if (attributes) {
      // The committed object keeps its line feeds and the working tree gets carriage returns, so the bytes on disk are
      // not the bytes stored: what a restore would put there is read through the same filter, or nothing would match.
      writeFileSync(path.join(dir, '.gitattributes'), `${attributes}\n`);
      for (const args of [['add', '-A'], ['commit', '-q', '-m', 'crlf'], ['checkout', '--', 'src/app.mjs']]) {
        // The file is gone before the checkout, so git writes it again and the filter runs over it.
        if (args[0] === 'checkout') rmSync(path.join(dir, 'src/app.mjs'));
        // process-proof: only git applies the filter, and only to a path it checks out again.
        const ran = spawnSync('git', ['-c', 'commit.gpgsign=false', '-c', 'user.email=t@example.com', '-c', 'user.name=Tester', ...args], { cwd: dir, encoding: 'utf8' });
        assert.equal(ran.status, 0, `${args.join(' ')}: ${ran.stderr}`);
      }
      assert.match(source(), /\r\n/u, 'the working tree holds what the filter put there');
    }
    // process-proof: the whole run shows the mutation landing on the file git names and coming back from its commit.
    const ran = mutate(dir, ['--file', file, '--from', NEEDLE, ...CHECKS_SOURCE]);
    assert.equal(ran.status, 0, `${file}: ${ran.stdout}${ran.stderr}`);
    assert.match(ran.stderr, /^mutate: replaced 3 occurrences in .*app\.mjs, none left$/mu, String(file));
    assert.equal(readFileSync(path.join(dir, 'seen.txt'), 'utf8'), '0', 'the check saw the file with every occurrence gone');
    assert.equal(source(), attributes ? before.replaceAll('\n', '\r\n') : before, `${file}: restored byte for byte`);
  }
});

test('a file of more than one read is mutated and put back whole, every chunk of it', (t) => {
  // process-proof: the file is read and written through one handle of a real file, and only a run of its own has one.
  const { dir } = repo(t);
  const long = path.join(dir, 'src/long.mjs');
  assert.ok(readFileSync(long).length > 2 * 64 * 1024, 'the fixture is longer than two reads');
  // process-proof: the verdict is the check's own exit status over the long file, which is a run of its own.
  const ran = mutate(dir, ['--file', 'src/long.mjs', '--from', NEEDLE, '--', process.execPath, 'reads-long.mjs']);
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
  assert.match(ran.stderr, /^mutate: replaced 1 occurrence in src\/long\.mjs, none left$/mu);
  assert.match(ran.stderr, /^mutate: the check exited 1; the check passed before the mutation and failed with it in place/mu);
  assert.equal(readFileSync(long, 'utf8'), LONG, 'every chunk is back, in order');
});

test('a mutation that changes nothing reports no verdict at all, and names which of the empty edits it was', (t) => {
  // process-proof: only the script itself shows that it never got as far as starting the check.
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
    // A file git does not track: a checkout of HEAD would not bring it back, so the mutation could not be undone.
    [['--file', 'ignored.txt', '--from', NEEDLE], /^mutate: ignored\.txt names no file git tracks in this worktree, so a restore from HEAD would not bring it back\. Nothing was mutated and nothing ran$/mu],
    // A file whose bytes do not come back from the text they decode to: a literal is text, and so is the write.
    [['--file', 'src/bytes.mjs', '--from', '//'], /^mutate: src\/bytes\.mjs is not UTF-8 text, so writing its text back would not write its bytes\. Nothing was mutated and nothing ran$/mu],
    // The same, for a name git would otherwise read as a pattern matching the tracked file beside it.
    [['--file', 'src/ap*.mjs', '--from', NEEDLE], /^mutate: src\/ap\*\.mjs names no file git tracks in this worktree, so a restore from HEAD would not bring it back\. Nothing was mutated and nothing ran$/mu],
    // A symlink would take the write to wherever it points, and give back the link rather than the text.
    [['--file', 'link.mjs', '--from', NEEDLE], /^mutate: link\.mjs is no regular file, so what is written to it is not what a restore from HEAD brings back\. Nothing was mutated and nothing ran$/mu],
    // A second path holding the same bytes: the write would reach it and the restore would not.
    [['--file', 'src/twin.mjs', '--from', NEEDLE], /^mutate: src\/twin\.mjs is one of 2 paths holding these very bytes, and a write through it changes every one of them, where a restore from HEAD replaces this path alone\. Nothing was mutated and nothing ran$/mu],
    // An option given twice: which of the two files it would have mutated is no run's to rely on.
    [['--file', 'src/app.mjs', '--file', 'src/nothing.mjs', '--from', NEEDLE], /^mutate: --file given more than once, so which of them decides is this reader's to pick and no run's to rely on\. Nothing was mutated and nothing ran$/mu],
    // A word in the place of an option name, as `--from` with no value of its own leaves, is read as no literal.
    [['--file', 'src/app.mjs', '--from', '--to', NEEDLE], /^mutate: the guard refuses is no option of this command, which takes --file, --from, --to, each with its value after it\. Nothing was mutated and nothing ran$/mu],
    [['--file', 'src/app.mjs', '--from'], /^mutate: --from was given no value\. Nothing was mutated and nothing ran$/mu],
    // No check at all: a mutation that reports on no run of anything is the same empty answer.
    [['--file', 'src/app.mjs', '--from', NEEDLE, '--'], /^mutate: usage: node scripts\/mutate\.mjs --file <path> --from <literal> \[--to <text>\] -- <command> \[args\.\.\.\]\. Nothing was mutated and nothing ran$/mu],
  ]) {
    // process-proof: the refusal is an exit status of its own, 2, which tells a mutation that never happened from a check that failed.
    const ran = mutate(dir, [...args, ...CHECKS_SOURCE.slice(0, args.at(-1) === '--' ? 0 : 3)]);
    assert.equal(ran.status, 2, `${args.join(' ')}: ${ran.stdout}${ran.stderr}`);
    assert.match(ran.stderr, says, args.join(' '));
    assert.doesNotMatch(ran.stderr, /the check (exited|was ended|could not start)/u, 'no verdict about a check that never ran');
    assert.equal(source(), before, args.join(' '));
    assert.equal(existsSync(path.join(dir, 'seen.txt')), false, 'the check wrote nothing, because it never ran');
  }
});

test('a check that does not pass before the mutation is refused, so a run that refused to judge is no proof', (t) => {
  // process-proof: the refusal reads the check's own exit status on the file as it stands, which is a run of its own.
  const { dir, source } = repo(t);
  const before = source();
  // `refuses.mjs` stands for a runner that refused to judge itself, as one whose name filter selected no case does: it
  // fails with no case of its own failing. Were that read as the mutation's doing, a stale case name would prove a fix
  // it never ran against. `nothing.mjs` is no file at all, which is how a setup error reads.
  for (const check of ['refuses.mjs', 'nothing.mjs']) {
    // process-proof: only running the check twice tells a case that fails already from one the mutation broke.
    const ran = mutate(dir, ['--file', 'src/app.mjs', '--from', NEEDLE, '--', process.execPath, check]);
    assert.equal(ran.status, 2, `${check}: ${ran.stdout}${ran.stderr}`);
    assert.match(ran.stderr, /^mutate: the check exited 1 on the file as it stands, with nothing mutated yet, so what it says is not about the mutation: a case that fails already, or a run that refused to judge itself, such as one whose name filter selected no case\. Nothing was mutated$/mu, check);
    assert.doesNotMatch(ran.stderr, /replaced \d+ occurrence/u, 'the file was never written to');
    assert.equal(source(), before, check);
  }
});

test('a target the restore could not reproduce is refused at the write, after the check has run', (t) => {
  // process-proof: these are reads of the file as it is about to be written, which needs the check to have run first.
  const { dir, source } = repo(t);
  const before = source();
  // A path marked assume-unchanged holds local edits while git calls the tree clean, so the earlier reads saw nothing;
  // the fixture's `links.mjs` is a check that passes and shares the target with a second path while it runs.
  // process-proof: only git's own index carries assume-unchanged, which is what makes the clean tree a lie here.
  const marked = spawnSync('git', ['update-index', '--assume-unchanged', 'src/app.mjs'], { cwd: dir, encoding: 'utf8' });
  assert.equal(marked.status, 0, marked.stderr);
  const edited = `${before}export const local = 1;\n`;
  for (const [check, held, says] of [
    [[process.execPath, '-e', ''], edited, /^mutate: src\/app\.mjs does not hold what HEAD holds, though git called the tree clean, as a path marked assume-unchanged does: it carries uncommitted work that status hid, so commit the fix first, by docs\/test-practice\.md, Keep the evidence of a run\. Nothing was mutated$/mu],
    // The local edit cleared, so only the second path the check gives it is left to refuse.
    [[process.execPath, 'links.mjs'], before, /^mutate: src\/app\.mjs is shared with another path now, which the check that just ran made it: a write would not reach the file a restore replaces\. Nothing was mutated$/mu],
  ]) {
    writeFileSync(path.join(dir, 'src/app.mjs'), held);
    // process-proof: the refusal lands between the check's own run and the write, which only a real run has an order for.
    const ran = mutate(dir, ['--file', 'src/app.mjs', '--from', NEEDLE, '--', ...check]);
    assert.equal(ran.status, 2, `${check.join(' ')}: ${ran.stdout}${ran.stderr}`);
    assert.match(ran.stderr, says, check.join(' '));
    assert.doesNotMatch(ran.stderr, /replaced \d+ occurrence/u, 'the file was never written to');
    assert.equal(source(), held, `${check.join(' ')}: every byte on disk is left as it was, the local edit included`);
  }
});

test('a check that takes the target away, or moves the folder on the way to it, is refused before the write', (t) => {
  for (const [check, says] of [
    ['removes.mjs', /^mutate: src\/app\.mjs could not be read after the check ran \(ENOENT\), which removed or renamed it\. Nothing was mutated$/mu],
    ['swaps.mjs', /^mutate: src\/app\.mjs leads to another file now than before the check ran: a write would land there, where a restore replaces the tracked path\. Nothing was mutated$/mu],
    // Another regular file of the same bytes at the same name: the name, the bytes and the resolved path all read as
    // they did, and the handle the run opens is of a file it never read. Only a device and an inode say so.
    ['swapped.mjs', /^mutate: src\/app\.mjs is not the one regular file of its own this run read any more, which the check that just ran made it: another file stands at that name\. Nothing was mutated$/mu],
  ]) {
    // process-proof: each of these checks leaves the tree it ran in rearranged, so each needs a repository of its own.
    const { dir } = repo(t);
    // process-proof: what the path leads to is read again after the check, which only a check of its own can change.
    const ran = mutate(dir, ['--file', 'src/app.mjs', '--from', NEEDLE, '--', process.execPath, check]);
    assert.equal(ran.status, 2, `${check}: ${ran.stdout}${ran.stderr}`);
    assert.match(ran.stderr, says, check);
    assert.doesNotMatch(ran.stderr, /replaced \d+ occurrence/u, 'the file was never written to');
    // Whatever the check left is what is there: the mutation reached none of it.
    const left = path.join(dir, 'src/app.mjs');
    assert.equal(existsSync(left), check !== 'removes.mjs', check);
    if (existsSync(left)) assert.equal(readFileSync(left, 'utf8'), SOURCE, check);
  }
});

test('a target the run cannot write to is refused before anything is mutated, and one locked while the check ran comes back in its bytes and says the mode did not', (t) => {
  // process-proof: what a write may do to a file is the filesystem's own answer, and only a real file has permissions.
  const { dir, source } = repo(t);
  // Read-only before the run: the write bit is none of git's business, so `git status` calls the tree clean and the
  // run gets as far as opening the file, where it finds out that nothing of its own could be written there.
  chmodSync(path.join(dir, 'src/app.mjs'), 0o400);
  let refused;
  let ran;
  let left;
  try {
    // process-proof: opening the file for writing is the run's own step, and a refusal there is an exit status of its own.
    refused = mutate(dir, ['--file', 'src/app.mjs', '--from', NEEDLE, ...CHECKS_SOURCE]);
    chmodSync(path.join(dir, 'src/app.mjs'), 0o600);
    // `locks.mjs` takes the write bit away once the mutation is in place, which is after the file was opened: the
    // handle carries the right to write from the moment it was opened, so the restore is not at the mercy of a check.
    // process-proof: a handle opened before a check and written through after it is an order only a real run has.
    ran = mutate(dir, ['--file', 'src/app.mjs', '--from', NEEDLE, '--', process.execPath, 'locks.mjs']);
    // Read before the reset below, which is this fixture's own doing and not the run's: what the run left is the mode
    // the check set, and a caller has no such `finally`.
    left = statSync(path.join(dir, 'src/app.mjs')).mode & 0o777;
  } finally {
    // Writable again before the file is read or removed, whatever the runs left.
    chmodSync(path.join(dir, 'src/app.mjs'), 0o600);
  }
  assert.equal(refused.status, 2, refused.stdout + refused.stderr);
  assert.match(refused.stderr, /^mutate: src\/app\.mjs could not be opened to write to it \(EACCES\)\. Nothing was mutated$/mu);
  assert.doesNotMatch(refused.stderr, /replaced \d+ occurrence/u, 'the file was never written to');
  // The bytes come back through the handle, which carries the right to write from the moment it was opened, so the
  // mode the check took away stops no restore. It does stop the verdict: the tree is not as this run found it while
  // the file is one a caller cannot write, so the run says which mode went where and ends at 3, and the mode is left
  // for a person rather than written over, as another writer's byte would be.
  assert.equal(ran.status, 3, ran.stdout + ran.stderr);
  assert.match(ran.stderr, /^mutate: src\/app\.mjs holds the bytes this run read again, but the check that just ran changed its mode from 0600 to 0400: the mode is left as it is, because one this run did not set is no more its own to write over than a byte would be\. Put the mode right by hand$/mu);
  assert.match(ran.stderr, /^mutate: the check exited 1; the check passed before the mutation and failed with it in place, so it holds the behaviour the mutation took away$/mu);
  assert.equal(source(), SOURCE, 'the file is back, though the check took the write bit away while it ran');
  assert.equal(left, 0o400, 'the mode the check set is left as it is');
});

test('a mode the first check changed is refused before the write, because the second check would run on another file', (t) => {
  // process-proof: a mode belongs to a real file, and a worktree git calls clean while one changed is a real repository.
  const { dir, source } = repo(t);
  let ran;
  let left;
  try {
    // A known mode first, so the pair the refusal names does not depend on the machine's umask.
    chmodSync(path.join(dir, 'src/app.mjs'), 0o600);
    // process-proof: the mode the run compares is the one its own first check left, which only a real check run leaves.
    ran = mutate(dir, ['--file', 'src/app.mjs', '--from', NEEDLE, '--', process.execPath, 'remodes.mjs']);
    left = statSync(path.join(dir, 'src/app.mjs')).mode & 0o777;
  } finally {
    chmodSync(path.join(dir, 'src/app.mjs'), 0o600);
  }
  assert.equal(ran.status, 2, ran.stdout + ran.stderr);
  assert.match(ran.stderr, /^mutate: src\/app\.mjs had its mode changed from 0600 to 0640 while the check ran, which git does not report: the second check would run on a file the first did not, so what it says would not be about the mutation\. Nothing was mutated$/mu);
  assert.doesNotMatch(ran.stderr, /replaced \d+ occurrence/u, 'the file was never written to');
  assert.equal(source(), SOURCE, 'the bytes are the ones the run found');
  assert.equal(left, 0o640, 'the mode the check set is the check\'s to explain, not this run\'s to put back');
});

test('a write the check made while it ran stops the run before the mutation, and that write stays on disk', (t) => {
  const changed = (entry) => new RegExp(`^mutate: the working tree changed while the check ran \\(${entry}\\), so another writer holds this worktree: the check judged a tree this run did not find, and what it says is not about the mutation\\. Nothing was mutated$`, 'mu');
  for (const [check, says, left] of [
    // The target itself, as a second agent editing the file under review leaves it. The tree read sees it, since the
    // target is a tracked file like any other, and names it.
    ['edits.mjs', changed('M src/app\\.mjs'), `${SOURCE}export const live = 1;\n`],
    // Any other path of the worktree: the restore would not reach it, but the check judged a tree this run did not
    // find, and the clean-tree read at the start says nothing about work that arrived since.
    ['writes.mjs', changed('\\?\\? src/live\\.mjs'), SOURCE],
    // A write `git status` cannot see at all, which is why the target's own bytes are read last of the three: the
    // mutation was worked out from the text that was there before, so writing it now would take the edit away, and
    // the restore after it would take it away again.
    ['hides.mjs', /^mutate: src\/app\.mjs changed since this run read it, while the check ran: the mutation was worked out from the text that was there then, so writing it now would take that change away, and the restore after it would take it away again\. Nothing was mutated$/mu, `${SOURCE}export const live = 1;\n`],
  ]) {
    // process-proof: each of these checks leaves the tree it ran in changed, so each needs a repository of its own.
    const { dir, source } = repo(t);
    // process-proof: the refusal lands between the check's own run and the write, which only a real run has an order for.
    const ran = mutate(dir, ['--file', 'src/app.mjs', '--from', NEEDLE, '--', process.execPath, check]);
    assert.equal(ran.status, 2, `${check}: ${ran.stdout}${ran.stderr}`);
    assert.match(ran.stderr, says, check);
    assert.doesNotMatch(ran.stderr, /replaced \d+ occurrence/u, 'the file was never written to');
    assert.equal(source(), left, `${check}: the check's own write is still there`);
    if (check === 'writes.mjs') assert.equal(readFileSync(path.join(dir, 'src/live.mjs'), 'utf8'), 'export const live = 1;\n', 'the path the check added is untouched');
  }
});

test('the file the run opened is the file it puts back, and a name that stopped leading to it is said so', (t) => {
  for (const [check, says, holds] of [
    // The check moves the mutated file away and leaves a link to it. The bytes come back in the file the run opened,
    // wherever the check put it, and the name is what is left for a person.
    ['relinks.mjs', 'put something else there', (dir) => assert.equal(readFileSync(path.join(dir, 'moved.mjs'), 'utf8'), SOURCE, 'the file the link leads to holds the bytes the run read')],
    // The check gives the target a second name: one file, two names, and the write reaches both.
    ['twins.mjs', 'gave it 2 names', (dir) => assert.equal(readFileSync(path.join(dir, 'src/copy.mjs'), 'utf8'), SOURCE, 'the second name leads to the same restored file')],
    // The check puts another regular file holding the source's own bytes at the name: the paths resolve to the same
    // place and the bytes there are the bytes the run read, so a reader of either would call the file restored.
    ['replaces.mjs', 'put something else there', (dir) => assert.equal(readFileSync(path.join(dir, 'src/app.mjs'), 'utf8'), SOURCE, 'what the check put there is left where it is')],
    // The check turns the folder on the way into a link: the name leads to this very file, by device and inode, and
    // down a path that is not the tracked one, which git reads as the tracked path gone.
    ['swaps-after.mjs', 'moved the folder on the way to it', (dir) => assert.equal(readFileSync(path.join(dir, 'elsewhere/app.mjs'), 'utf8'), SOURCE, 'the file under its new path holds the bytes the run read')],
  ]) {
    // process-proof: each of these checks rearranges the paths of the tree it ran in, so each needs a repository of its own.
    const { dir } = repo(t);
    // process-proof: a handle outliving a rename is the whole claim, and only a real run holds one across a real check.
    const ran = mutate(dir, ['--file', 'src/app.mjs', '--from', NEEDLE, '--', process.execPath, check]);
    assert.equal(ran.status, 3, `${check}: ${ran.stdout}${ran.stderr}`);
    assert.match(ran.stderr, new RegExp(`^mutate: src/app\\.mjs holds the bytes this run read again, but the name no longer leads to that file alone: the check that just ran ${says}\\. Put the name right by hand$`, 'mu'), check);
    assert.match(ran.stderr, /^mutate: the check exited 1; the check passed before the mutation and failed with it in place/mu, check);
    holds(dir);
  }
});

test('the file comes back from the bytes this run read, even where HEAD moved under it, and never over another write', (t) => {
  for (const [check, status, says, left] of [
    // A second agent commits while the mutation is in place, as one sharing the worktree does: HEAD then holds the
    // mutation, so a checkout of the path out of HEAD would put the mutation back and call the file restored.
    ['commits.mjs', 0, /^mutate: the check exited 1; the check passed before the mutation and failed with it in place, so it holds the behaviour the mutation took away$/mu, SOURCE],
    // That agent writes its own text into the target instead: this run's copy over it would take that write away, so
    // the file is left as it is, which is a status of its own whatever the check said about the mutation.
    ['takes.mjs', 3, /^mutate: src\/app\.mjs holds neither this run's mutation nor the bytes it read, so something else wrote it after the mutation landed: it is left as it is, because this run's copy over it would take that write away\. Put it right by hand before anything else$/mu, 'export const theirs = 1;\n'],
  ]) {
    // process-proof: each of these checks leaves a commit or a write of its own behind, so each needs a repository of its own.
    const { dir, source } = repo(t);
    // process-proof: the restore runs as the command ends, after a check that wrote in the same worktree, which no call inside this process shows.
    const ran = mutate(dir, ['--file', 'src/app.mjs', '--from', NEEDLE, '--', process.execPath, check]);
    assert.equal(ran.status, status, `${check}: ${ran.stdout}${ran.stderr}`);
    assert.match(ran.stderr, says, check);
    assert.equal(source(), left, `${check}: the bytes this run read, or the write it would not go over`);
    if (check !== 'commits.mjs') continue;
    // process-proof: what HEAD holds is git's own answer, and it is what a checkout of the path would have put on disk.
    const head = spawnSync('git', ['show', 'HEAD:src/app.mjs'], { cwd: dir, encoding: 'utf8' });
    assert.equal(head.status, 0, head.stderr);
    assert.equal(head.stdout, SOURCE.replaceAll(NEEDLE, ''), 'HEAD holds the mutation the check committed, which is what a checkout of it would bring back');
  }
});

test('an unclean tree, and a check that cannot tell an empty selection, are refused before anything is mutated', (t) => {
  // process-proof: the clean-tree refusal reads git's own view of the tree, which only a real repository has.
  const { dir, source } = repo(t);
  const before = source();
  const uncommitted = /^mutate: the working tree holds uncommitted changes, which a restore would take along with the mutation: commit the fix first, by docs\/test-practice\.md, Keep the evidence of a run\. Nothing was mutated and nothing ran$/mu;
  const bare = /^mutate: the check is a bare `node --test` with a name filter, which reports a pass when the filter selected no test case: run it as `node scripts\/run-tests\.mjs --test-name-pattern \.\.\.`, which refuses an empty selection\. Nothing was mutated and nothing ran$/mu;
  for (const [command, says, more, dirty] of [
    [[process.execPath, '--test', '--test-name-pattern', 'a case', 'src/app.mjs'], bare, {}, false],
    [[process.execPath, '--test', '--test_name_pattern=a case', 'src/app.mjs'], bare, {}, false],
    // The check inherits NODE_OPTIONS from the run, so a filter set there is a filter of its own.
    [[process.execPath, '--test', 'src/app.mjs'], bare, { NODE_OPTIONS: '--test-name-pattern="a case"' }, false],
    // `--test` among the words is what marks a bare run, so naming the runner, by any spelling of its path, exempts
    // nothing: such a run is node's own, and node's own is the one that cannot tell an empty selection.
    [[process.execPath, '--test', '--test-name-pattern', 'a case', 'my-run-tests.mjs'], bare, {}, false],
    [[process.execPath, '--test', '--test-name-pattern', 'a case', 'scripts/run-tests.mjs'], bare, {}, false],
    [[process.execPath, '--test', '--test-name-pattern', 'a case', 'run-tests.mjs'], bare, {}, false],
    // A run with no filter reports every case of the file it ran, and the runner, which passes node no `--test` of its
    // own because it adds that to the run it starts, refuses an empty selection itself: neither is the hole this refuses.
    [[process.execPath, '--test', 'src/app.mjs'], null, {}, false],
    [[process.execPath, 'scripts/run-tests.mjs', '--test-name-pattern', 'a case', 'src/app.mjs'], null, {}, false],
    // An uncommitted file anywhere in the tree, which a restore would take along with the mutation.
    [[process.execPath, 'check.mjs'], uncommitted, {}, true],
  ]) {
    if (dirty) writeFileSync(path.join(dir, 'src/other.mjs'), 'export const other = 1;\n');
    // process-proof: which check the script agrees to run at all is a decision of the command, before any file moves.
    const ran = mutate(dir, ['--file', 'src/app.mjs', '--from', NEEDLE, '--', ...command], more);
    const given = `${command.join(' ')} ${more.NODE_OPTIONS ?? ''}`;
    assert.equal(ran.status === 2, Boolean(says), `${given}: ${ran.stdout}${ran.stderr}`);
    if (says) assert.match(ran.stderr, says, given);
    assert.equal(source(), before, given);
  }
});
