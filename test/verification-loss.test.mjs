// Two ways a change silently destroys the verification it was meant to prove, and what the repository does about each.
//
// 1. A slice. Replacing a block of a test file by slicing from one anchor to another takes every check between them,
//    and the suite still passes, because what is gone is coverage rather than behaviour. It happened twice in one
//    session on one file, caught by review both times: one slice took a row's colour check out of a case whose case
//    count never moved. The counter below reads 357 checks before that slice and 356 after it, with 41 cases either
//    way, so a count of cases alone would have seen nothing. The guard counts a changed test file's checks at the base
//    and at the head and reports a file that lost some, unless the change itself says why. Replacing a named block by
//    its own text, rather than by a range, is what avoids the loss in the first place.
// 2. A restore. A mutation run that restores the tree between mutations from the index takes the agent's own
//    uncommitted fix with the mutation, and a case that then fails because the fix is gone reads exactly like one that
//    fails for the reason under test. The same restore takes another agent's live edit when it comes from a checkout
//    of HEAD: one file went that way at row 5 of 40 while a fix round held the same worktree. `scripts/mutate.mjs` is
//    the helper that holds all of it (test/mutate.test.mjs), the requirement is stated in docs/test-practice.md for
//    any run a session writes itself, and the case at the end of this file holds the doc to it.

import '../scripts/test-state.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, symlinkSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { stubGitSpawn } from '../plugins/aidrian/lib/git.mjs';
import { changedFiles, diffLines } from '../plugins/aidrian/lib/review/diff.mjs';
import { lex } from '../scripts/code-shape-lex.mjs';
import { blobsByOid, committedReads, display, REMOTE, treeAt } from './committed-diff.mjs';
import { repo } from './review-run-fixture.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const { commits, required, statement } = committedReads('check-loss', 'npm test -- test/verification-loss.test.mjs');

// A call to a test runner's own declaration, which the suite counts as a case.
const CASES = new Set(['test', 'it', 'describe']);
// Where every clause of the rule is written, named by each refusal: the block a reason goes in, and the one case that
// can carry none, a module replaced at its path by something that is no regular file. The case at the end of this file
// holds the heading, so the pointer cannot go stale while the section is renamed.
const SECTION = 'docs/test-practice.md § Checks a change takes away';
// The reason a change gives for the checks it removes, on a line of the file's opening comment block that the change
// itself adds. The line is read trimmed, so a committed file whose lines end in CRLF gives the same reason as one that
// does not: the carriage return is not part of what the reason says.
const REMOVED = /^\/\/\s*checks-removed:\s*(\S.*)$/u;

// The checks `source` holds: every assertion call (`assert(…)`, `assert.equal(…)`, `t.assert.ok(…)`) and every case
// declaration (`test(…)`, `t.test(…)`, `it(…)`, `describe(…)`). It counts tokens, so a name inside a string, a
// template, a comment or a regular expression counts for nothing, and `/re/.test(s)` is no case. A declaration
// (`function test(…)`) is not a call. A miscount this leaves is the same at both ends of the comparison.
export function countChecks(source) {
  const tokens = lex(source);
  let found = 0;
  for (const [i, token] of tokens.entries()) {
    if (token.type !== 'word' || tokens[i + 1]?.value !== '(') continue;
    const object = ['.', '?.'].includes(tokens[i - 1]?.value) ? tokens[i - 2] : null;
    if (object) {
      if (object.type === 'word' && (object.value === 'assert' || (object.value === 't' && token.value === 'test'))) found += 1;
      continue;
    }
    if (tokens[i - 1]?.value === 'function') continue;
    if (token.value === 'assert' || CASES.has(token.value)) found += 1;
  }
  return found;
}

// The lines of `source` that hold a reason, as line numbers. Only the file's opening comment block is read, the run of
// blank and `//` lines before anything else, where a `//` can be nothing but a comment: no string, template or block
// comment is open there, whatever the rest of the file holds. Reading the whole file would mean deciding whether a `//`
// deep inside it is code, text or comment, which no tokenizer settles for certain, and a reason that is really fixture
// text would be a silent way to clear a guard that exists to stop a silent loss. The reason also explains lines the
// file no longer holds, so the head of the file is where a later reader looks for it anyway.
function reasons(source) {
  const found = new Set();
  for (const [i, line] of source.split(/\r?\n/u).entries()) {
    // JavaScript ends a comment at a lone carriage return and at U+2028 and U+2029 as well, which git counts inside one
    // line: past one of those the rest of the line may be code, so the block ends there rather than at the next line.
    if (/[\r\u2028\u2029]/u.test(line)) break;
    const text = line.trim();
    if (text === '') continue;
    // A hashbang can open nothing either, and an executable module needs it on its first line to run at all.
    if (i === 0 && text.startsWith('#!')) continue;
    if (!text.startsWith('//')) break;
    if (REMOVED.test(text)) found.add(i + 1);
  }
  return found;
}

// The files whose check count fell, as problems naming the file and the drop. Each file is `{ file, base, head,
// addedAt }`, `addedAt` the head-side line numbers the change added, which is where its reason has to be: a reason
// already at the base covered an earlier change, and covers this one for nothing.
export function findings(files) {
  const problems = [];
  for (const { file, base, head, addedAt } of files) {
    const before = countChecks(base);
    const after = countChecks(head);
    if (after >= before) continue;
    const said = reasons(head);
    if (addedAt.some((line) => said.has(line))) continue;
    problems.push(`${display(file)}: ${before} checks at the base, ${after} now, ${before - after} gone: put back the checks the edit removed, or add a "// checks-removed: <reason>" line to this file's opening comment block in this change (${SECTION}).`);
  }
  return problems;
}

// Every committed test module the change modified or changed the type of, read at both ends. Which files those are
// comes from git's own change status, so a file the change deleted or added is left out because git says so, not
// because a read came back empty, and every surviving candidate must be in both commits' listings or the guard fails
// rather than passing it unread. A modified file is read whether it lost lines or only gained them, since an assertion
// wrapped in a block comment is a loss with no line removed, and a module replaced at the same path by anything that
// is no regular file holds no source at all. The cost is three git processes, a listing a commit and one batch, so
// it does not grow with the number of files the change touches.
const MODIFIED = new Set(['M', 'T']);
// The modes a listing gives a regular file, the only entry whose bytes are the module's own source. A symlink holds its
// destination, which may read like a call and is none; a gitlink holds a commit of another repository, which this one
// may not even have. Neither is source, so neither is read, and a module that became one holds no check at all.
const SOURCE = new Set(['100644', '100755']);

// What the check read, { head, problems }: the commit it judged, so a red result can name it.
function inspect(root, env) {
  const { from, head } = commits(root, env);
  const changes = required('the change status', () => changedFiles(root, from, head));
  const { addedAt } = required('the added lines', () => diffLines(root, from, head, ['test/']));
  const candidates = changes
    .filter(({ file, status }) => MODIFIED.has(status) && file.startsWith('test/') && file.endsWith('.mjs'))
    .map(({ file }) => file).sort();
  if (candidates.length === 0) return { head, problems: [] };
  const trees = ['head', 'base'].map((side, i) => required(`the ${side} listing`, () => treeAt(root, i === 0 ? head : from, 'test/')));
  const ends = candidates.map((file) => trees.map((tree) => required(`${display(file)} in a listing`, () => tree.get(file))));
  const wanted = ends.flat().filter(({ mode }) => SOURCE.has(mode)).map(({ oid }) => oid);
  const blobs = required('the objects', () => blobsByOid(root, [...new Set(wanted)]));
  // An entry that is no regular file is read as no source rather than as text, and never asked for: a gitlink names a
  // commit this repository may not hold, and asking for one would end the whole comparison in a read error.
  const text = ({ mode, oid }) => (SOURCE.has(mode) ? required(`the object of ${display(oid)}`, () => blobs.get(oid)) : '');
  return {
    head,
    problems: findings(candidates.map((file, i) => ({
      file,
      base: text(ends[i][1]),
      head: text(ends[i][0]),
      addedAt: addedAt[file] ?? [],
    }))),
  };
}

const guard = (root, env) => inspect(root, env).problems;

// Fails with the report, or returns when the commit holds no file that lost checks. The check below fails through
// this, so no one reads a report the check itself would not raise.
function report(root, env) {
  const { head, problems } = inspect(root, env);
  if (problems.length) assert.fail(statement(head, problems));
}

test('no committed test file of this change lost checks without saying why', () => {
  report(ROOT, process.env);
});

test('assertions and cases count, in every form the suite writes them', () => {
  const source = [
    'test("one", () => { assert.equal(a, b); });',
    'test("two", async (t) => { await t.test("inner", () => { t.assert.ok(a); }); });',
    'it("three", () => { assert(a); describe("group", () => {}); });',
    'assert.deepEqual(rows, [1, 2]);',
  ].join('\n');
  assert.equal(countChecks(source), 9);
  // A comment ends at every line terminator JavaScript has, so code after a lone carriage return, U+2028 or U+2029 is
  // counted: reading it as comment would undercount both ends and report a loss that never happened, or hide one.
  for (const end of ['\n', '\r', '\u2028', '\u2029']) {
    assert.equal(countChecks(`// a header comment${end}test('a case', () => assert.ok(a));`), 2, JSON.stringify(end));
  }
  const quiet = [
    '// test("commented out", () => { assert.ok(a); });',
    'const text = "test(\'in a string\', () => assert.ok(a))";',
    'const shape = `test(${name}) assert.equal`;',
    'if (/^test\\(/u.test(line) && name.test(line)) check(line);',
    'function test(name, body) {}',
    'const asserted = assert;',
  ].join('\n');
  assert.equal(countChecks(quiet), 0);
});

const FILE = 'test/label.test.mjs';
const HEADER = '// The label and its boundaries, one case over every one of them.';
const BASE = [
  HEADER,
  "import assert from 'node:assert/strict';",
  "import test from 'node:test';",
  '',
  'function label(n) {',
  "  if (n === 0) return 'none';",
  "  return n === 1 ? 'one' : 'many';",
  '}',
  '',
  "test('the label names every boundary', () => {",
  "  assert.equal(label(0), 'none');",
  "  assert.equal(label(1), 'one');",
  "  assert.equal(label(2), 'many');",
  '});',
  '',
].join('\n');
// What a slice from one anchor to the next leaves behind: the boundary between them is gone, and nothing fails.
const SLICED = BASE.replace("  assert.equal(label(1), 'one');\n", '');
const lost = (file, gone = 1) => `${file}: 4 checks at the base, ${4 - gone} now, ${gone} gone: put back the checks the edit removed, or add a "// checks-removed: <reason>" line to this file's opening comment block in this change (${SECTION}).`;
const LOST = lost(FILE);
// The same file with `text` as the reason, in the opening comment block, which is where the guard reads one.
const explained = (text) => SLICED.replace(HEADER, `// checks-removed: ${text}\n${HEADER}`);

test('a slice that takes a check from a passing suite is reported, and a reason in the change clears it', (t) => {
  // process-proof: a check count falls only between two commits, which needs git's own history of a real edit.
  const r = repo(t, { baseFiles: { [FILE]: BASE }, change: (write) => write(FILE, SLICED) });
  assert.throws(() => guard(r.dir, {}), /origin\/main/u);
  // process-proof: the comparison must start where a fetched main left the tracking ref, never at this branch's tip.
  r.git('update-ref', REMOTE, 'main');
  // process-proof: only a real run shows that the sliced file still passes, which is why the suite cannot see the loss.
  const run = spawnSync(process.execPath, ['--test', FILE], { cwd: r.dir, encoding: 'utf8' });
  assert.equal(run.status, 0, `the sliced file must still pass: ${run.stderr}`);
  // The verdict is the commit's, not the working tree's, and the failure the check raises says whose it is.
  const judged = inspect(r.dir, {});
  assert.deepEqual(judged.problems, [LOST]);
  assert.throws(() => report(r.dir, {}), (error) => error.message.startsWith(`Committed tests at ${judged.head}, not the working tree: 1 site.`)
    && error.message.includes(LOST), 'the failure carries the report, under the commit it judged');

  // The reason has to be the change's own, in the opening comment block, and say something.
  r.write(FILE, SLICED.replace(HEADER, `// checks-removed:\n${HEADER}`));
  r.commit('an empty reason');
  assert.deepEqual(guard(r.dir, {}), [LOST]);
  r.write(FILE, explained('the boundary moved to test/boundary.test.mjs'));
  r.commit('the reason this change removed it');
  assert.deepEqual(guard(r.dir, {}), []);

  // Putting the check back clears it too, and a file that only gains checks has nothing to explain.
  r.write(FILE, BASE.replace("test('the label", "test('the name', () => assert.ok(label(3)));\n\ntest('the label"));
  r.commit('the boundary back, and one more case');
  assert.deepEqual(guard(r.dir, {}), []);

  // A check wrapped in a block comment is a loss whose diff removes no line at all, and the count still falls.
  r.write(FILE, BASE.replace("  assert.equal(label(1), 'one');", "  /*\n  assert.equal(label(1), 'one');\n  */"));
  r.commit('the boundary commented out, adding lines and removing none');
  assert.deepEqual(guard(r.dir, {}), [LOST]);

  // A module replaced at the same path by a link keeps no check of its own, and git calls that a type change rather
  // than a modification. The link holds its destination, which is no source however much it reads like a call.
  r.write('test/other.test.mjs', BASE);
  r.commit('a second module to link to');
  unlinkSync(path.join(r.dir, FILE));
  symlinkSync("other.test.mjs; test('x', () => assert.ok(1)); assert.ok(2)", path.join(r.dir, FILE));
  r.commit('the module replaced by a link whose destination reads like code');
  assert.deepEqual(guard(r.dir, {}), [lost(FILE, 4)]);
  assert.throws(() => guard(path.join(r.dir, 'absent'), {}), /HEAD/u);
});

test('the guard reads both commits in one git process each, however many files the change touches', (t) => {
  const rows = [...Array.from({ length: 12 }, (_, i) => `test/row-${i}.test.mjs`)];
  // process-proof: what this case bounds is the git processes the guard starts, which only real history starts at all.
  const r = repo(t, { baseFiles: Object.fromEntries(rows.map((file) => [file, BASE])), change: (write) => write(rows[0], SLICED) });
  // process-proof: the comparison starts at the tracking ref a fetch leaves, and this case reads the calls after it.
  r.git('update-ref', REMOTE, 'main');
  // The one-time system-config lookup runs before the counting, so both runs below are counted alike.
  assert.equal(guard(r.dir, {}).length, 1);
  let calls = 0;
  stubGitSpawn((program, args, options) => {
    calls += 1;
    // process-proof: every counted call reaches real git, since a stub that answered instead would bound nothing.
    return spawnSync(program, args, options);
  });
  t.after(() => stubGitSpawn());
  assert.equal(guard(r.dir, {}).length, 1);
  const one = calls;
  // HEAD, the merge base, the status, the diff, a listing a commit and one batch of objects: a read a file would grow
  // with the change instead.
  assert.ok(one <= 8, `one changed file took ${one} git calls`);
  for (const file of rows.slice(1)) r.write(file, SLICED);
  r.commit('the same slice in every other row');
  calls = 0;
  assert.equal(guard(r.dir, {}).length, rows.length);
  assert.equal(calls, one, `twelve changed files took ${calls} git calls against ${one} for one`);
});

test('a reason counts only from the opening comment block, and only where this change added it', () => {
  const anywhere = Array.from({ length: 40 }, (_, line) => line + 1);
  const file = { file: FILE, base: BASE, head: SLICED, addedAt: anywhere };
  assert.deepEqual(findings([file]), [LOST]);
  assert.deepEqual(findings([{ ...file, head: explained('the boundary moved') }]), []);
  // A committed file whose lines end in CR LF says the same thing.
  assert.deepEqual(findings([{ ...file, head: explained('the boundary moved').replaceAll('\n', '\r\n') }]), []);
  // The reason comes with the change: the same line already at the base belonged to an earlier one.
  assert.deepEqual(findings([{ ...file, head: explained('the boundary moved'), addedAt: [] }]), [LOST]);
  // Past the opening block nothing is read, so no fixture text, string or stray comment clears a loss, and a tokenizer's
  // reading of a `//` deep in a file, which no tokenizer settles for certain, decides nothing here.
  for (const [where, head] of [
    ['a comment beside the code', SLICED.replace("test('the label", "// checks-removed: a reason beside the case\ntest('the label")],
    ['a template literal', `const fixture = \`\n// checks-removed: fixture text\n\`;\n${SLICED}`],
    ['a block comment', `/*\n// checks-removed: a reason inside a block comment\n*/\n${SLICED}`],
    ['a string', `const note = "// checks-removed: a reason inside a string";\n${SLICED}`],
    ['code on the same line', `const note = 1; // checks-removed: a reason after code\n${SLICED}`],
  ]) {
    assert.deepEqual(findings([{ ...file, head }]), [LOST], where);
  }
  // JavaScript ends a comment at a lone carriage return and at U+2028 and U+2029, which git counts inside one line:
  // past one of those the rest of the line is code, and a template it opens makes the lines under it text.
  for (const end of ['\r', '\u2028', '\u2029']) {
    const head = `// a header line${end}const fixture = \`\n// checks-removed: fixture text\n\`;\n${SLICED}`;
    const [problem, ...rest] = findings([{ ...file, head }]);
    // The count the template leaves is not the point; that the file is still reported is.
    assert.match(problem ?? '', /^test\/label\.test\.mjs: 4 checks at the base, \d now/u, JSON.stringify(end));
    assert.deepEqual(rest, []);
  }
  // An executable module needs its hashbang on the first line, and may still explain a removal under it.
  assert.deepEqual(findings([{ ...file, head: `#!/usr/bin/env node\n${explained('the boundary moved')}` }]), []);
  const [message] = findings([{ ...file, file: `test/\x1b${'a'.repeat(1000)}.mjs` }]);
  assert.ok(message.length <= 512 && !/\p{Cc}/u.test(message), message.slice(0, 80));
  assert.doesNotMatch(message, /label|assert/u);
});

test('one batch answers each path exactly, and a module git calls modified is never passed unread', (t) => {
  const odd = 'test/row\nb.test.mjs';
  const gone = 'test/gone.test.mjs';
  // process-proof: how git frames a path that holds a newline is what this case reads, and only git frames one.
  const r = repo(t, {
    baseFiles: { [FILE]: BASE, [odd]: BASE, [gone]: BASE },
    change: (write, dir) => {
      write(FILE, SLICED);
      write(odd, SLICED);
      unlinkSync(path.join(dir, gone));
    },
  });
  // process-proof: the comparison starts at the tracking ref a fetch leaves, over a history git alone can hold.
  r.git('update-ref', REMOTE, 'main');
  // Each file's own counts, and nothing for the module git calls deleted: a list framed by lines would answer one
  // request with the next path's blob, and a deletion read as a missing blob would look the same as an unreadable one.
  assert.deepEqual(guard(r.dir, {}), [lost(FILE), lost(display(odd))]);
  // Nothing is asked for by path, so a listing answers a path that holds a newline as one record, and an object is
  // asked for by its id. An id a read cannot answer for, and anything but a blob, is no text.
  const listing = treeAt(r.dir, 'HEAD', 'test/');
  assert.equal(listing.get(odd).type, 'blob');
  assert.equal(blobsByOid(r.dir, [listing.get(odd).oid]).get(listing.get(odd).oid), SLICED);
  assert.equal(blobsByOid(r.dir, ['not-an-object-id']), null);

  // Two names a file system kept apart can read back as one, where the second would answer for the first: a listing
  // whose paths do not stay apart is no answer at all.
  const entry = (name) => Buffer.concat([Buffer.from(`100644 blob ${'a'.repeat(40)}\t`), name, Buffer.from([0])]);
  const alike = Buffer.concat([
    entry(Buffer.concat([Buffer.from('test/a'), Buffer.from([0xff]), Buffer.from('.mjs')])),
    entry(Buffer.from('test/a\uFFFD.mjs')),
  ]);
  stubGitSpawn(() => ({ status: 0, stdout: alike, stderr: Buffer.alloc(0) }));
  assert.equal(treeAt(r.dir, 'HEAD', 'test/'), null);
  stubGitSpawn();

  // A module git calls modified that a listing does not name fails the guard rather than passing unchecked, and says
  // which file it could not read: a short answer is no proof that a module holds no checks.
  stubGitSpawn((program, args, options) => {
    // process-proof: every other read of the guard must still reach real git while one listing comes back short.
    const real = spawnSync(program, args, options);
    if (!args.includes('ls-tree')) return real;
    const kept = real.stdout.toString('utf8').split('\0').filter((record) => record !== '' && !record.endsWith(`\t${FILE}`));
    return { ...real, stdout: Buffer.from(kept.map((record) => `${record}\0`).join(''), 'utf8') };
  });
  t.after(() => stubGitSpawn());
  assert.throws(() => guard(r.dir, {}), /test\/label\.test\.mjs in a listing/u);
});

test('the test-practice doc holds the section each refusal names, and what a path with no waiver must do', () => {
  const text = readFileSync(path.join(ROOT, 'docs/test-practice.md'), 'utf8');
  // Every refusal points here, so the heading it names has to be the heading that is there.
  const [file, heading] = SECTION.split(' § ');
  assert.equal(file, 'docs/test-practice.md');
  assert.ok(text.includes(`\n## ${heading}\n`), `the doc has no "## ${heading}" section`);
  const practice = text.replace(/\s+/gu, ' ');
  // The one transition the waiver cannot serve, and what a change that means it does instead.
  assert.match(practice, /replaced at its path with a symlink or a gitlink holds no source/u);
  assert.match(practice, /that path has no waiver at all/u);
  assert.match(practice, /leaves a regular file at the old path, one that re-exports or re-runs the new one/u);
  // The requirement, and the reason it is not about lost work: contaminated evidence reads like proof.
  assert.match(practice, /Commit the fix before the first mutation/u);
  assert.match(practice, /restore(?:s)? from that commit, never from the index or the base branch/u);
  assert.match(practice, /`git status --porcelain` prints nothing/u);
  assert.match(practice, /reads exactly like one that fails for the reason under test/u);
  // What a restore does instead of a checkout of HEAD, and the window it has to read again: a run holds the worktree
  // across two check runs, so the clean tree it started from says nothing about work that arrived since.
  assert.match(practice, /puts the file back by writing the very bytes it read/u);
  assert.match(practice, /It never checks the path out of HEAD to restore it, and it reads the file and the tree again right before the write/u);
  assert.match(practice, /a file holding neither the mutation nor the bytes the run read is left exactly as it is/u);
  // Who may hold the worktree while it runs, which is the other half of the same loss.
  assert.match(practice, /A mutation run is a writer/u);
  assert.match(practice, /an agent dispatched to re-read or review the branch is a writer too/u);
});
