// `aidrian test changed`: runs the test files a change touches, the local check the push-first rule
// (lib/rules/push-first.mjs, docs/hooks.md#push-first) names instead of a full suite, which CI runs on the pushed head.
// The change is the checkout's net difference from `--base`, else from the merge base with the default branch on
// `origin`, else from the branch's own remote copy (changeBase): the committed, uncommitted, and untracked files that
// differ from it and that git does not ignore. It is a diff of two trees, not a walk of the commits between them, so a
// file a commit edited and a later one restored differs from neither tree and selects no test, with `--all` too.
// A test file it touches
// is one the change itself adds or edits, one that names a changed file (needlesOf), or a Go `_test.go` beside a changed
// `.go` file. Config.json `testing.changedAlso` adds the ones no name leads to (alsoTests).
// A nested package's tests are left out, since its own runner runs them. With no `testing.changedCommand`, the
// files go to `node --test`, so a test file must also be a module node loads with no flag (NODE_MODULE); any other file
// in a test folder, such as a fixture, is an input, and its tests are the ones that name it. A configured command gets
// every changed file in a test folder that is a file on disk, outside a nested package, as it is, and the tests that name it. With nothing to run it prints the
// node runner's zero summary, so its row shows no test passed, and supports no claim.
// A common file is named by half the tests of a big suite, so config.json `testing.changedLimit` caps how many run: the
// closest to the change (closestTests), with a line that says how many are left to CI, on stdout in the run line and on
// stderr under `--list`, and the names of every one of them on stderr in both forms, which is where stdout is the file
// list alone. The test files the change edits, the ones `testing.changedAlso` adds, the ones of the change
// the unpushed part also selects (recentTests), and a file not named as a test run past it too.
// Every left-out name is printed, with no cap: a reader's question is whether the test that covers the change they just
// made is among the ones the run never exercised, and a count, or a list cut at some number of names, answers it for
// every file but the one they are looking for. A count alone was read as a whole run once (docs/hooks.md#push-first).
// `--all` runs every one too, so the two lists still differ by exactly the names this one prints.
// What the limit promises, and no more: it never drops a test of the change in favour of one only an already-pushed
// commit selects. What the change holds is the base's business, above (changeBase), and a selection no limit touched is
// the same with `--all`.
// The command is config.json `testing.changedCommand`, else `npm test --` when package.json has a test script, with the
// files after it; its exit status is the command's, and it records its own row (lib/test-run.mjs recordedRun).
// When that command ends in jest or `node --test` (testRunner), which read a file as a pattern, each file goes with its
// pattern characters escaped as that runner reads them (literalPattern), so a path such as `app/[org]/page.test.ts` runs its tests.

import { lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { CODE_FILE, TEST_FILE } from './check-runs.mjs';
import { commandConfig } from './config.mjs';
import { isFile } from './fs.mjs';
import { currentRoot, runGit, saidNone, WHOLE_TREE_BUFFER } from './git.mjs';
import { findProject } from './project.mjs';
import { pathPattern } from './review/plan.mjs';
import { remoteCopy } from './rules/push-first.mjs';
import { lexPipeline, readInvocation } from './shell-lex.mjs';
import { recordedRun, RUN_USAGE, runTest } from './test-run.mjs';
import { usageLines } from './usage.mjs';

export { TEST_FILE };

// A module `node --test` loads on every supported Node with no flag; a TypeScript project sets `testing.changedCommand`.
export const NODE_MODULE = /\.[cm]?js$/u;

// The file names a git call lists, or null when it failed. Every call that lists asks for `-z`, so git quotes no name, and
// takes WHOLE_TREE_BUFFER, so runGit reads a list cut at the buffer as no answer.
const listed = (result) => (result.status === 0 ? result.stdout.split('\0').filter(Boolean) : null);
const WHOLE = { maxBuffer: WHOLE_TREE_BUFFER };

// The commit the change is read against, or null when none can be found: the merge base of HEAD with the default branch
// on `origin`, where the branch left the integration branch, so the whole branch is the change; else, with no merge base
// to find, the branch's own remote copy, as on a branch of unrelated history or one whose `origin/<default>` was never
// fetched. With `base`, that revision, as the commit it names, so a value git would read as an option is none.
// The remote copy was once preferred over the merge base while it was behind HEAD, and a branch with more commits than
// its last push then read only the unpushed ones. A pushed commit's tests are no less part of the change: CI runs the
// whole suite on the pushed head, and this command is what a session runs instead of that suite, so leaving a pushed
// commit out made the local check pass on a change it had not read.
// Every answer is the commit changedFiles compares against, never a tip it reads a merge base from: the base a run
// names is then the base it used. Each of these is an answer git gave; it throws on a read git could not finish, so a
// base it could not read is never passed off as a base that is not there (against, push-first.mjs remoteCopy).
// Where HEAD and a revision have more than one best common ancestor, as criss-cross merges leave, the revision itself is
// the base, and changedFiles compares against it as it is: git refuses `diff --merge-base` there, and choosing one of
// the ancestors would pick between selections that differ, with nothing to say which. It is a different comparison, not
// a wider one: it counts what others merged into the revision since, and leaves out a file the checkout and that tip
// changed to the same contents after the ancestors, whose test either ancestor would select (docs/hooks.md#push-first).
export function changeBase(root, { base = null, defaultBranch = 'main', git = runGit } = {}) {
  // What `rev` offers as a base, or null when nothing of that name is there: `commit` is `rev` resolved, `shared` the
  // one ancestor `rev` has in common with HEAD where there is exactly one, `rev` itself where there is more than one,
  // and null where git says there is none. It throws on a read git could not finish, which is no answer at all:
  // reading one as absence would move the base to something narrower, or to none, while the run reported an ordinary
  // selection — a smaller answer passed off as a whole one, which is the failure this command exists to remove.
  // Git refuses to peel a name with 1 and nothing both for a name that resolves to nothing and for one whose commit
  // object it cannot read, as a pruned object or an interrupted fetch leaves, so resolving the name on its own, which
  // needs no object, separates a base that is not there from a base git could not read: the name of a pruned commit
  // resolves, and a name the repository holds nothing for does not (git.mjs saidNone). A read that never finished
  // answers neither way, and reading it as absence is this command's own failure one probe deeper.
  // Git answers the ancestry question with 0 and the list, or with 1 and nothing for no common ancestor; any other
  // status is a question it could not answer, such as a missing object or a call that timed out.
  // `guard` is for a revision a caller named, which git must not read as an option.
  const against = (rev, guard = []) => {
    const read = git(['rev-parse', '--verify', '--quiet', ...guard, `${rev}^{commit}`], root);
    if (read.status !== 0) {
      const named = git(['rev-parse', '--verify', '--quiet', ...guard, rev], root);
      if (saidNone(named)) return null;
      throw new Error(`git could not read ${rev} as a commit`);
    }
    // The commit it resolved to, never `rev` again: a hash is no option, whatever a caller passed.
    const commit = read.stdout.trim();
    const merged = git(['merge-base', '--all', 'HEAD', commit], root);
    if (![0, 1].includes(merged.status)) throw new Error(`git could not read what HEAD and ${rev} have in common`);
    const bases = merged.status === 0 ? merged.stdout.split('\n').map((line) => line.trim()).filter(Boolean) : [];
    return { commit, shared: bases.length === 1 ? bases[0] : (bases.length ? commit : null) };
  };
  // A caller's own revision is the comparison it asked for, with no history in common too, as changedFiles reads it then.
  if (base) {
    const given = against(base, ['--end-of-options']);
    return given ? (given.shared ?? given.commit) : null;
  }
  // A default branch that shares no commit with HEAD, as for an orphan branch, is no base at all: its tree is unrelated,
  // and comparing against it would select unrelated tests and miss the ones the change needs. The branch's own remote
  // copy comes first there, and with neither, the command says it cannot read the change.
  const merged = against(`refs/remotes/origin/${defaultBranch}`);
  if (merged?.shared) return merged.shared;
  const copy = remoteCopy(root, git);
  const from = copy ? against(copy.ref) : null;
  if (!from) return null;
  // The copy as it is where git reports no ancestor between them, as a shallow checkout holding both trees does: it is
  // the same line of work either way, and git compares the checkout with the pushed tree whether or not it can see how
  // they are joined. An unrelated default branch gets no such benefit of the doubt.
  return from.shared ?? from.commit;
}

// The files the change touches, from the checkout's top, or null when git cannot say. The change is read from where the
// branch left `base`, so what others merged there since is not part of it; from `base` itself when the two share no commit.
export function changedFiles(root, base, git = runGit) {
  const names = (...from) => listed(git(['diff', '--name-only', '--no-renames', '-z', ...from, '--'], root, WHOLE));
  const diffed = names('--merge-base', base) ?? names(base);
  const untracked = listed(git(['ls-files', '-z', '--others', '--exclude-standard'], root, WHOLE));
  return diffed && untracked ? [...new Set([...diffed, ...untracked])].sort() : null;
}

// A script named as a test, which no other test imports. A module in a test folder named otherwise, such as a helper, is
// one tests import, and a fixture named like a test, such as `expected.test.json` or a `.jsx` one `node --test` does not
// load, one tests read: their users are searched for too.
const NAMED_TEST = /(?:\.(?:test|spec)|_test)\.[cm]?[jt]sx?$/u;

// Of the files a change selects, the ones Node's runner or Jest finds as a test by name or by a `__tests__` folder, each
// name only for the extensions the runner that finds it loads. Jest's names reach React: `a.test.tsx`, `a.spec.jsx`, a
// bare `test.ts`, and anything under `__tests__`. Node's three remaining names, `a-test.js`, `a_test.ts`, `test-a.mjs`,
// are its alone, and it loads no `.jsx` or `.tsx`, so a React file named that way is a helper and takes no test's place.
// A limit counts these (countedTest, closestTests); TEST_FILE says which are selected.
const JEST_NAMED_TEST = /(?:(?:^|[/.])(?:test|spec)|(?:^|\/)__tests__\/.*)\.[cm]?[jt]sx?$/u;
const NODE_NAMED_TEST = /(?:[_-]test|(?:^|\/)test-[^/]*)\.[cm]?[jt]s$/u;
const countedTest = (file) => JEST_NAMED_TEST.test(file) || NODE_NAMED_TEST.test(file);

// The words a test names a changed file by, each written as patternsOf reads it: a code file by its name, and by its name with no extension, as an import often
// writes it (`./check-runs`); `index.*` by its folder and name; a fixture in a test folder by its path and its name, as a
// test joins it to its folder; any other file by its path, including the package-relative spelling under plugins/<package>/.
// touchedTests searches none for a file the runner runs itself.
export function needlesOf(file) {
  if (!CODE_FILE.test(file)) {
    const needles = [file];
    const relative = /^plugins\/[^/]+\/(.+)$/u.exec(file)?.[1];
    if (relative) needles.push(relative);
    if (TEST_FILE.test(file)) needles.push(path.posix.basename(file));
    return [...new Set(needles)];
  }
  const name = path.posix.basename(file);
  const stem = name.replace(/\.[^.]+$/u, '');
  const named = name.startsWith('index.') ? path.posix.join(path.posix.basename(path.posix.dirname(file)), name) : name;
  const short = name.startsWith('index.') ? path.posix.join(path.posix.basename(path.posix.dirname(file)), stem) : stem;
  return [...new Set([named, ...(short.length >= 4 ? [short] : [])])];
}

// A file whose tests import it by path: the ones of any other language name it as a word, such as Python's `app.models`.
const PATH_IMPORTS = /\.(?:[cm]?[jt]sx?|json)$/u;
const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
// Unicode word constituents, including combining marks and join controls, plus filename punctuation.
const PATH_WORD = '\\p{L}\\p{N}\\p{M}\\p{Pc}\\p{Cf}.\\-';

// The regular expressions a test names a changed file by, one a needle, so a short name such as `call` never matches inside
// another word, such as `hookCall` or `hook-call.mjs`:
// - A non-code plugin path cannot be the start of a longer filename; other full paths stand anywhere.
//   A name with its extension stands apart from the letters, digits, `_`, `-`, and `.` of a longer one.
// - A name with no extension stands as an import or a path writes it: after a quote, a quote and an alias sign such as
//   `#` or `@`, a `/`, or a template's `}`, and before a quote, a `.`, a `/`, a query's `?`, or a template's `$`; or after
//   a folder and before anything that ends a word, such as `node bin/server --port 0`. Where imports are words, or the name is distinct on its own by a
//   capital letter, such as `useAuth` imported from a folder's index, it is any whole word.
export function patternsOf(file) {
  const extension = path.posix.extname(file);
  return needlesOf(file).map((needle) => {
    const text = literal(needle);
    if (!CODE_FILE.test(file) && /^plugins\/[^/]+\//u.test(file)) {
      // Full paths and explicit fixture basenames may follow a slash. A package-relative spelling
      // is bare or ./ at a lexical boundary, never the suffix of another qualified package.
      const fixtureName = TEST_FILE.test(file) && needle === path.posix.basename(file);
      const prefix = needle === file || fixtureName
        ? `(?<![${PATH_WORD}])` : `(?<![${PATH_WORD}/])(?:\\./)?`;
      return `${prefix}${text}(?![${PATH_WORD}])`;
    }
    if (needle === file && file.includes('/')) return text;
    if (extension && needle.endsWith(extension)) return `(?<![\\w.-])${text}(?![\\w-])`;
    if (!PATH_IMPORTS.test(file) || /[A-Z]/u.test(needle)) return `(?<!\\w)${text}(?!\\w)`;
    return `(?<=["'\`][#@~$]?|[/}])${text}(?=["'\`./$?])|(?<=[\\w.}]/)${text}(?![\\w-])`;
  });
}

// False for a path not on disk too, such as one git still lists below a folder that a file replaced.
function isLink(file) {
  try {
    return lstatSync(file).isSymbolicLink();
  } catch {
    return false;
  }
}

// The test files the change touches: the changed ones that still exist, then the ones that name a changed file. A test
// file in a nested package, a folder below the top with a package.json of its own, is left out: its own runner runs it.
// `nodeOnly`, for the default `npm test --` command, keeps only NODE_MODULE test files, and leaves Go to a configured command.
// It throws when git cannot list or search the files: a failed search is not a change that no test touches.
export const touchedTests = (root, files, git, options) => [...rankedTests(root, files, git, options).keys()].sort();

// The same files, each with how far it is from the change: 0 one it edits, 1 one named after a changed file, such as
// `call-args.test.mjs` for `call.mjs`, or beside it in Go, 2 one that names a changed file, 3 one that reaches it through a helper.
export function rankedTests(root, files, git = runGit, { nodeOnly = false } = {}) {
  const all = listed(git(['ls-files', '-z', '--cached', '--others', '--exclude-standard'], root, WHOLE));
  if (!all) throw new Error('git could not list the files');
  const exists = new Set(all);
  const packages = all.filter((file) => file.includes('/') && path.posix.basename(file) === 'package.json').map((file) => `${path.posix.dirname(file)}/`);
  const isTest = (file) => TEST_FILE.test(file) && (!nodeOnly || NODE_MODULE.test(file));
  const nested = (file) => packages.some((folder) => file.startsWith(folder));
  const ours = (file) => isTest(file) && !nested(file);
  // A file on disk too: git still lists a tracked file deleted, or replaced by a folder, until that is staged.
  const own = files.filter((file) => ours(file) && exists.has(file) && isFile(path.join(root, file)));
  // No search for the users of a file named as a test, which the runner gets. A helper or a fixture it gets too is searched
  // for: run alone it can pass with no test in it. So is a file left out of `own`.
  const runs = new Set(own.filter((file) => NAMED_TEST.test(file)));
  const searched = files.filter((file) => !runs.has(file));
  // Go tests a package from the same folder, and names no file: every `_test.go` beside a changed `.go` file.
  const goFolders = new Set(files.filter((file) => file.endsWith('.go') && !file.endsWith('_test.go')).map((file) => path.posix.dirname(file)));
  const beside = nodeOnly ? [] : all.filter((file) => file.endsWith('_test.go') && goFolders.has(path.posix.dirname(file)));
  const inFolder = (file) => TEST_FILE.test(file) && !nested(file);
  // The files of the test folders that name one of `files`. One fixed-string search finds the ones that hold a needle, which
  // git does in a fraction of a pattern's time; then only those are read for the needle as a name, and the symbolic links,
  // which git does not search.
  const links = all.filter((file) => inFolder(file) && isLink(path.join(root, file)));
  const naming = (files) => {
    if (!files.length) return [];
    const needles = [...new Set(files.flatMap(needlesOf))].flatMap((needle) => ['-e', needle]);
    const held = git(['grep', '--no-recurse-submodules', '--no-color', '--untracked', '-l', '-z', '-F', ...needles, '--'], root, WHOLE);
    if (![0, 1].includes(held.status)) throw new Error('git could not search the tests for the changed files');
    const names = new RegExp([...new Set(files.flatMap(patternsOf))].join('|'), 'u');
    return [...new Set([...(listed(held) ?? []), ...links])].filter((file) => inFolder(file) && isFile(path.join(root, file)) && names.test(readFileSync(path.join(root, file), 'utf8')));
  };
  const found = naming(searched);
  const direct = found.filter(isTest);
  const through = [];
  // A file in a test folder that names a changed file and is no test itself, such as a helper that imports it, brings the
  // files that name it in turn, and so on, through data files too. Only code files reached that way go to the runner.
  // A helper and a test in any language of CODE_FILE count, not JavaScript alone.
  const inputs = (files) => files.filter((file) => !(isTest(file) && NAMED_TEST.test(file)));
  const reached = new Set(found);
  for (let next = inputs(found); next.length;) {
    const users = naming(next).filter((file) => !reached.has(file));
    for (const file of users) reached.add(file);
    through.push(...users.filter((file) => isTest(file) && CODE_FILE.test(file) && !file.endsWith('.json')));
    next = inputs(users);
  }
  const stems = files.filter((file) => CODE_FILE.test(file)).map((file) => path.posix.basename(file).replace(/\.[^.]+$/u, ''));
  const namesake = (file) => stems.some((stem) => path.posix.basename(file).startsWith(stem) && /^[-_.]/u.test(path.posix.basename(file).slice(stem.length)));
  // Only files on disk reach the runner, whatever selected them: git lists a stale entry until its removal is staged.
  const ranks = new Map();
  for (const [rank, group] of [own, [...beside, ...[...direct, ...through].filter(namesake)], direct, through].entries()) {
    for (const file of group) if (!ranks.has(file) && isFile(path.join(root, file))) ranks.set(file, rank);
  }
  return ranks;
}

// The files of `ranks` (rankedTests) to run under `limit`, 0 for none: the closest first, then the ones of `keep`, then
// by name. The ones the change edits, the `also` ones of `testing.changedAlso`, and the `keep` ones always run, past the
// limit too. It counts only files named as a test (countedTest): any other may be a helper with no test in it, or a
// test, so it always runs and takes no test's place.
// `keep` is what the part of the change no push carries yet selects on its own (recentTests). A limit ranks a test the
// branch pushed days ago level with one the next push adds, and sorted by name the older one then took the newer one's
// place: reading the whole branch would have removed a test from the local run, the failure this selection exists to
// prevent, in a new place. So the limit never spends a place on a test only an already-pushed commit selects.
// It orders and holds back files the selection already has: a `keep` file outside `ranks` and `also` is no part of the
// change and is not added. The change is a net difference from the base, so a file one commit edited and a later one
// restored is not in it, though it differs from the pushed copy; the base decides that, never the limit
// (docs/hooks.md#push-first names the case).
// `left` is what it held back, by name and sorted, for the caller to print: a run says which files it never exercised,
// not only how many.
export function closestTests(ranks, also, limit, keep = []) {
  const all = new Map([...ranks, ...also.map((file) => [file, 0])]);
  const kept = new Set(keep.filter((file) => all.has(file)));
  const order = (file) => (kept.has(file) ? 0 : 1);
  const counted = [...all.keys()].filter(countedTest).sort((a, b) => all.get(a) - all.get(b) || order(a) - order(b) || (a < b ? -1 : 1));
  const must = (file) => all.get(file) === 0 || kept.has(file);
  const left = new Set(limit ? counted.slice(limit).filter((file) => !must(file)) : []);
  return { tests: [...all.keys()].filter((file) => !left.has(file)).sort(), total: all.size, left: [...left].sort() };
}

// The test files the part of the change no push carries yet selects on its own, for closestTests's `keep`: the change
// against the branch's remote copy, under the same `limit`. None with no limit, since nothing is then left out, and none
// on a branch with no remote copy, where every commit is unpushed and the two selections are the same.
// It costs one more pass of rankedTests, over the smaller set of files, and only where a limit can leave a test out.
// Only for the base this command chooses itself: with `--base` the caller named the comparison, nothing widened, and a
// commit outside that comparison must not rank its files, least of all while the run names that base as the one it used.
// It throws when git cannot read the change, which an empty answer would pass off as a branch with nothing unpushed,
// dropping this protection in silence under an ordinary truncation notice. A remote-tracking ref pruned between the
// lookup and the diff reaches it.
// `within` is the selection this pass protects, so its own cap counts only files that selection can keep. Capping first
// and discarding after spent a place on a file the selection does not hold, such as a test file restored to the base's
// contents, which is rank 0 here and absent there; the place then went to a test only a pushed commit selects, ahead of
// an unpushed one still eligible — this branch's own displacement, arriving through the fix for it.
export function recentTests(root, { limit, nodeOnly, rules, within, git = runGit }) {
  const copy = limit ? remoteCopy(root, git) : null;
  if (!copy) return [];
  const files = changedFiles(root, copy.ref, git);
  if (!files) throw new Error(`git could not read the change against ${copy.remote}/${copy.branch}`);
  if (!files.length) return [];
  const ranks = new Map([...rankedTests(root, files, git, { nodeOnly })].filter(([file]) => within.has(file)));
  return closestTests(ranks, alsoTests(files, rules).filter((file) => within.has(file)), limit).tests;
}

// The tests `testing.changedAlso` adds for the changed `files`: a rule's `tests` when one of its `paths` matches a changed
// file, a removed one included. It is for a test that names none of the files it reads, such as one that walks a folder.
export function alsoTests(files, rules = []) {
  const matched = rules.filter((rule) => rule.paths.map(pathPattern).some((pattern) => files.some((file) => pattern.test(file))));
  return [...new Set(matched.flatMap((rule) => rule.tests))];
}

// The command that runs test files, or null: the configured one, else `npm test --` for a package.json test script.
export function testCommand(root, testing = {}) {
  if (testing.changedCommand) return testing.changedCommand;
  try {
    return JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))?.scripts?.test ? 'npm test --' : null;
  } catch {
    return null;
  }
}

// The runner a test command ends in, `jest` or `node` (`node --test`), or null for any other: the program its last
// command runs, read by the shell lexer, after `npx`, `bunx`, `pnpx` and their options, or `pnpm exec` and `yarn exec`;
// else the package.json script that command runs (`npm test`, `npm run <name>`, and their pnpm, yarn, and bun forms),
// followed at most 5 deep. Both read a file argument as a pattern: jest as a regular expression, node as a glob.
// Jest given `--runTestsByPath`, as its own word on the way and not `=false`, reads exact paths, so it is none.
export function testRunner(root, command, depth = 0, scripts = null) {
  const words = lastCommandWords(command);
  const [program, ...rest] = words;
  if (program === 'jest') return jestMode(rest);
  if (program === 'node') {
    const { runner, at } = nodeRunner(rest);
    // Jest reads only the words after its entry point, the script node's scan found; node's own `--` comes before it.
    return runner === 'jest' ? jestMode(rest.slice(at + 1)) : runner;
  }
  const script = scriptName(words);
  if (script === null || depth >= 5) return null;
  if (scripts === null) {
    try {
      scripts = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))?.scripts ?? {};
    } catch {
      return null;
    }
  }
  // The words after the script's name, past one `--`, go to the script's own command, as the package manager passes them.
  const forwarded = words.slice(script.at);
  if (forwarded[0] === '--') forwarded.shift();
  const body = scripts[script.name];
  return typeof body === 'string' ? testRunner(root, [body, ...forwarded.map(quote)].join(' '), depth + 1, scripts) : null;
}

// Jest's path mode for the words it is given: exact paths with `--runTestsByPath`, not `=false`, before any `--`, after
// which jest reads every word as a pattern; else patterns.
function jestMode(words) {
  const options = words.includes('--') ? words.slice(0, words.indexOf('--')) : words;
  return options.some((word) => /^--runTestsByPath(?:=(?!false$).*)?$/u.test(word)) ? null : 'jest';
}

// Node's options that take the next word as their value.
const NODE_VALUE_OPTIONS = new Set(['-r', '--require', '--import', '--loader', '--experimental-loader', '--conditions', '-C', '--env-file',
  '--inspect-port', '--input-type', '--title', '--watch-path', '--test-reporter', '--test-reporter-destination', '--test-name-pattern',
  '--test-skip-pattern', '--test-concurrency', '--test-shard', '--test-timeout']);

// What `node <words>` runs, as { runner, at }: jest when its script, at `at`, is jest's entry point, the node runner when
// `--test` comes before the script, else none: a script's own arguments name no runner.
// SHORTCUT: an option that takes its value as the next word and is not in NODE_VALUE_OPTIONS ends the scan there, as
// does a package runner option of that kind outside dropOptions's list; and words forwarded to a package script reach
// its command as written, though an npm it runs with no `--` of its own takes their options for npm's. Each review
// round found one more such case, and a full argument reader per runner and package manager would replace these rules.
function nodeRunner(words) {
  // The script at `at`: jest when it is jest's entry point.
  const script = (at) => ({ runner: JEST_ENTRY.test(words[at] ?? '') ? 'jest' : null, at });
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i];
    if (word === '--test') return { runner: 'node', at: i };
    // After node's own `--`, the next word is the script.
    if (word === '--') return script(i + 1);
    if (!word.startsWith('-')) return script(i);
    if (NODE_VALUE_OPTIONS.has(word)) i += 1;
  }
  return { runner: null, at: words.length };
}

// Jest's entry point as a node script.
const JEST_ENTRY = /(?:^|\/)(?:jest\/bin\/jest\.js|\.bin\/jest)$/u;

// The words of the last command of `text`, its program's base name first, after a package runner's own words; none for
// one the shell fills in.
function lastCommandWords(text) {
  const last = lexPipeline(String(text)).segments.filter((segment) => segment.length > 0).at(-1);
  if (!last) return [];
  const invocation = readInvocation(last);
  if (invocation.dynamic || typeof invocation.program !== 'string') return [];
  let words = [invocation.program, ...invocation.args.map((token) => token.text)].filter((word) => typeof word === 'string');
  for (let peeled = 0; peeled < 3; peeled += 1) {
    const head = path.basename(words[0] ?? '');
    if (['npx', 'bunx', 'pnpx'].includes(head)) words = dropOptions(words.slice(1));
    else if (['pnpm', 'yarn'].includes(head) && words[1] === 'exec') words = dropOptions(words.slice(2));
    else break;
  }
  return words.length ? [path.basename(words[0]), ...words.slice(1)] : [];
}

// `words` from its first word that is not an option, as a package runner reads its own options; `-p` and `--package` take a value.
function dropOptions(words) {
  let i = 0;
  while (i < words.length && words[i].startsWith('-')) i += ['-p', '--package', '-c', '--call', '--cache', '--userconfig', '--registry'].includes(words[i]) ? 2 : 1;
  return words.slice(i);
}

// The package.json script a command's words run, as { name, at }, `at` the index of the first word after its name, or
// null: `npm test`, `npm run <name>`, `pnpm|yarn [run] <name>`, `bun run <name>`.
function scriptName([manager, verb, next]) {
  if (!['npm', 'pnpm', 'yarn', 'bun'].includes(manager) || verb === undefined || verb.startsWith('-')) return null;
  if (['run', 'run-script'].includes(verb)) return next && !next.startsWith('-') ? { name: next, at: 3 } : null;
  if (manager === 'bun') return null;
  if (['test', 't', 'tst'].includes(verb)) return { name: 'test', at: 2 };
  return manager === 'npm' ? null : { name: verb, at: 2 };
}

// A file as the runner `runner` (testRunner) reads it as itself: a Next.js segment such as `[id]` or `(group)` is
// otherwise a character class or a group, and the runner finds no test in it. Jest's regular expression takes a
// backslash before each such character. Node's glob takes none, so each glob character goes inside a class, as `[[]`;
// a parenthesis is no glob character there.
export function literalPattern(file, runner) {
  if (runner === 'jest') return file.replace(/[[\](){}*?+|^$\\]/gu, '\\$&');
  if (runner === 'node') return file.replace(/[[\]{}*?]/gu, '[$&]');
  return file;
}

const quote = (word) => (/^[\w@%+=:,./-]+$/u.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`);

export const commands = {
  test: {
    usage: `changed [--base <revision>] [--all] [--list] | ${RUN_USAGE}`,
    about: 'run only the test files the change touches: changed test files and the ones that name a changed file, against --base or where the branch left the default branch, and the ones testing.changedAlso adds, the closest testing.changedLimit of them unless --all, always with the changed and added ones, the ones the unpushed part of the change selects on its own, and any file not named as a test; --list prints them, with the base and the name of every file the limit left out on stderr; or run one test command, in the background too, and record how it ended for the pull request body rule',
    async run(args) {
      if (args[0] === 'run') return runTest(args.slice(1));
      const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { base: { type: 'string' }, list: { type: 'boolean' }, all: { type: 'boolean' } } });
      if (positionals.length !== 1 || positionals[0] !== 'changed') {
        console.error(usageLines('test', commands.test.usage, 'usage: ').join('\n'));
        return 2;
      }
      const root = currentRoot(process.cwd());
      const project = findProject(process.cwd());
      if (!root) {
        console.error('aidrian test changed: not in a git checkout');
        return 2;
      }
      const config = project ? commandConfig(project) : null;
      let base = null;
      try {
        base = changeBase(root, { base: values.base ?? null, defaultBranch: config?.git.defaultBranch });
      } catch (error) {
        // A read git could not finish. A base that is not there is no error of its own: the line below reports it.
        console.error(`aidrian test changed: ${error.message}, so no base was chosen: run it again`);
        return 2;
      }
      const files = base ? changedFiles(root, base) : null;
      if (!files) {
        console.error(`aidrian test changed: git cannot read the change against ${values.base ?? base ?? 'a base'}; pass --base <revision>`);
        return 2;
      }
      const also = alsoTests(files, config?.testing?.changedAlso);
      // Never left out in silence: the rule would then guard nothing.
      const missing = also.filter((file) => !isFile(path.join(root, file)));
      if (missing.length) {
        console.error(`aidrian test changed: config.json testing.changedAlso names ${missing.join(', ')}, which is no file here: fix the rule`);
        return 2;
      }
      const command = testCommand(root, config?.testing);
      const nodeOnly = !config?.testing?.changedCommand;
      // A rule's test passes the same check as a found one: the default command loads only NODE_MODULE files.
      const unloadable = nodeOnly ? also.filter((file) => !NODE_MODULE.test(file)) : [];
      if (unloadable.length) {
        console.error(`aidrian test changed: config.json testing.changedAlso names ${unloadable.join(', ')}, which the default command does not load: set testing.changedCommand`);
        return 2;
      }
      const limit = values.all ? 0 : (config?.testing?.changedLimit ?? 0);
      let ranks;
      let recent;
      try {
        ranks = rankedTests(root, files, runGit, { nodeOnly });
        // The paths this selection holds, so the pass that protects it counts no file it would discard.
        const within = new Set([...ranks.keys(), ...also]);
        recent = values.base ? [] : recentTests(root, { limit, nodeOnly, rules: config?.testing?.changedAlso, within });
      } catch (error) {
        console.error(`aidrian test changed: ${error.message}, so no test was chosen: run it again`);
        return 2;
      }
      const { tests, left } = closestTests(ranks, also, limit, recent);
      const rest = left.length ? `; ${left.length} more touch the change and are left to CI (testing.changedLimit ${limit}), --all runs them` : '';
      // Every file the limit held back, by name, on stderr in both forms: under `--list` stdout is the file list a caller
      // passes to a runner, and in the run form it is the line that names the command. No cap and no filter: the limit
      // already keeps every file the change edits and every one the unpushed part selects, so each name here is one the
      // whole change selected, and the reader is the only one who knows which of them covers the line they just wrote.
      const nameLeft = () => {
        if (left.length) console.error(`aidrian test changed: left to CI (testing.changedLimit ${limit}):\n${left.join('\n')}`);
      };
      // The runner would read it as an option, which can filter out every test and pass.
      const dashed = tests.filter((file) => file.startsWith('-'));
      if (dashed.length) {
        console.error(`aidrian test changed: ${dashed.join(', ')} starts with a dash, so a test runner reads it as an option: rename it`);
        return 2;
      }
      if (values.list) {
        console.log(tests.join('\n'));
        // The base too, on stderr beside the count, so a reader of the list sees what the selection was read against:
        // on stdout it would reach the caller that passes the list to a runner.
        console.error(`aidrian test changed: ${tests.length} test file(s) against ${base}${rest}`);
        nameLeft();
        return 0;
      }
      if (!tests.length) {
        console.log(`aidrian test changed: no test file touches the ${files.length} changed file(s) against ${base}\nℹ tests 0\nℹ pass 0\nℹ fail 0`);
        return 0;
      }
      if (!command) {
        console.error(`aidrian test changed: no command runs test files here; set config.json testing.changedCommand. The files:\n${tests.join('\n')}`);
        return 2;
      }
      const runner = testRunner(root, command);
      const line = `${command} ${tests.map((file) => quote(literalPattern(file, runner))).join(' ')}`;
      console.log(`aidrian test changed: ${tests.length} test file(s) against ${base}${rest}: ${line}`);
      nameLeft();
      return recordedRun({ file: line, shell: true, line: ['aidrian', 'test', ...args].map(quote).join(' '), label: 'aidrian test changed', cwd: root, project, config });
    },
  },
};
