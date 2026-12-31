# Writing and reviewing tests

Start with the failure a user would notice. Run the smallest case that reproduces it before the fix,
then run the same case after it. Record the command, the wrong result and the corrected result.
A setup error is not proof of the bug. A skipped case, an empty selection or a missing measurement
is not a pass or a measured zero. A mutation that edited nothing is no mutation, either.
[Keep the evidence of a run](#keep-the-evidence-of-a-run) holds the two commands that refuse to report on nothing.
Attribute the failure before it counts: read why the case failed, and shape the fixture so only the guard
under test can decide it. A case can fail for a missing import rather than for the behaviour, and it can pass
with its guard removed because something else refused the same thing — a write-boundary case seeded the limits
exchange and sent its reading within the same millisecond, so the rule that keeps the newer reading turned the
write away and the case passed either way.

A check that counts or compares occurrences holds its collector too, with a case built to produce a known count above
one from records that share the key the collector could merge them on, such as two send-backs with the same text, and
asserts the count the collector reports: one that never saw two alike cannot tell one from two. A live proof that
collected its send-backs into a set keyed on their text read two naming the same brief as one, so its clause requiring
exactly one passed on every run for the wrong reason.

Mutate a new assertion before reporting it: it counts once the thing it is about has been changed and the case
watched to fail. One written from the text its author has just written inherits whatever that text got wrong and
passes for the wrong reason — a phrase check satisfied by a negative list elsewhere in the same section, a guard
that could not fire because slicing at a missing heading returns a truthy character — and writing it more
carefully is not the fix. Where a function decides the thing, key the check to a value read from it rather than to
prose the author controls, which is what deriving a text's claim from the function does below. Where only the prose
states it, narrow the window to the clause that carries the rule, so a neighbouring sentence cannot satisfy it.

Assert the observable result: which paths changed, which operation was refused, what the next session
received. For a refusal, also check that the forbidden effect did not happen. Avoid snapshots of wording,
copies of the policy in the expected result and assertions that merely repeat the implementation.

For hook parity, distinguish event registration, callback output and host consumption. An event name
in a binary establishes no delivery. A payload fixture proves the adapter's answer, not that the host
puts it in a model request. Cite the host's output parser or a live request for a delivery claim, including
whether it reads plain stdout or JSON; otherwise state what remains unverified. The compaction checklist's
[Codex limit](providers/codex.md#the-compaction-checklist-does-not-reach-codex) is one such distinction.

A test that holds a set names what must be in it, never only how many: compare it with an expectation derived from
another source, or, where extra rows are allowed, assert each required member and that the selection is not empty.
A pinned count breaks when another branch adds an unrelated row, after both branches passed their checks alone.
The [child-process budgets](test-processes.md#child-process-budget) cap cost and hold no set, so they stay counts.

A digest or a required phrase over text proves that the text did not change, never that it is still true.
Where text a session receives states what a function does, derive the claim from the function: run it over the rows
the claim is about and assert its answer, so a change to the function fails the case that quotes the text and names
the text to re-read. Keep the digest beside it — one catches a changed text, the other a changed meaning, and dropping
either trades one blind spot for another. `test/opencode-merge-bodies.test.mjs` holds both over the OpenCode bodies'
claims about `aidrian pr checks`.

## Keep the evidence of a run

- Keep a run's whole output in a file and filter the file, never the stream: a filter on the stream loses the
  failure's message and diff. The end of the file holds the [run summary](contributing.md#build-and-check).
- Give each run a separate private log file, created exclusively with `mktemp` in the session's own folder.
  A fixed name in a shared temporary folder is not run-owned evidence. This is a logging rule for the caller,
  not automatic capture or enforcement by the runner.
- Read the test command's own exit status, never that of a pipeline or of the command that shows the log.
- Commit the fix before the first mutation. A run that takes the fix away, or mutates the code, to watch a
  case fail restores from that commit, never from the index or the base branch, and refuses to start unless
  `git status --porcelain` prints nothing. A restore from the index takes the session's own uncommitted work
  along with the mutation, and a case that then fails because the fix is gone reads exactly like one that
  fails for the reason under test: what such a restore costs is the evidence, not the work, which is why the
  clean tree comes first.
- Make the mutation with `node scripts/mutate.mjs --file <path> --from '<literal>' [--to '<text>'] -- <check>`. It runs
  the check on the file as it stands, where it has to pass; replaces every occurrence of the literal; reads the file
  back; runs the check again; and puts the file back by writing the very bytes it read. It holds the clean-tree rule
  above for you, and the file must be one tracked regular path that no second path shares and whose bytes on disk are
  the bytes HEAD holds, since a path git calls clean while it differs from HEAD carries uncommitted work that status
  hid; it reads the target again after the check, because a check can move, share, replace it or change its mode in
  between, and git reports no part of a mode but the execute bit.
  It exits 0 only when the file
  really changed **and** the check went from passing to failing; 1 when the check passed with the fix taken away, which
  is a case that pins nothing; 2 when nothing was mutated, including when the check did not pass beforehand, where a
  case that fails already and a run that refused to judge itself — one whose name filter selected no case, a setup
  error, a budget over its limit — are told from the mutation's own doing; and 3 when the file was left other than the
  run found it, which outranks whatever the check said and is the one status to act on at once.
- **A mutation run is a writer, and it holds the worktree for two whole check runs.** It never checks the path out of
  HEAD to restore it, and it reads the file and the tree again right before the write. The clean tree it found at the
  start says nothing about work that arrived since: a checkout of HEAD writes the committed bytes over an edit no
  commit holds, the next row's restore takes that edit away again, and the dirty guard reports it only afterwards —
  which is how one file was checked out over a live edit at row 5 of 40. So a change to the target since the run read
  it stops the run before the write, a change anywhere in the tree stops it too, and a file holding neither the
  mutation nor the bytes the run read is left exactly as it is. From the write on it reaches the file through one open
  handle and never by its name again: a name is resolved at every use, so a check that renames the target, gives it a
  second name, or puts another file at its name moves neither the write nor the restore onto another file, and whether
  the name still leads to that file is then a question of its own, answered by a device and an inode. Run nothing else that writes in that worktree
  meanwhile: an agent dispatched to re-read or review the branch is a writer too whenever its verification runs this,
  a proof script, or a formatter, which the `orchestration` skill says in the orchestrator's own words,
  in `references/review-rules.md` § A writer in a worktree.
  A mutation is itself an untested claim, and one that edited nothing reports a verdict all the same: on one branch
  three did, two because the sentence they targeted wraps across lines, which the helper names as such, and one because
  it stripped a single mention and left nine others, which replacing every occurrence prevents. The case then passed and
  read as a weak assertion, and a correct assertion was nearly rewritten on that reading.
- Run one case by name as `node scripts/run-tests.mjs --test-name-pattern '<words>' test/<file>.test.mjs`, or the same
  words after `npm test --`, never as `node --test --test-name-pattern '<words>' <file>`. Node has no mode that fails
  on an empty selection: a pattern that matches no case leaves it running every file it was given, counting each file
  itself as one passing test, so the run exits 0 and prints `tests 1, pass 1` with no case in it (node v24.21.0). A run
  that takes the fix away then reads that as the case passing without the fix, which is how renaming or rewording a case
  turns the proof a pull request body and a lesson's expect line carry into a claim about nothing. The script reads the
  cases the run really ran, from each file's own count rather than the root's, which counts those files, and exits 1
  when a filter selected none, naming the filter on stderr above the summary and never in it, where an argument of the
  run may not go, so the command cannot answer `pass` about nothing. It reads the filter from the arguments and from
  `NODE_OPTIONS`, in either spelling node takes, and from every word of them, including after a test file, where node
  reads one as that file's own argument and filters by nothing: such a run answers for cases that all ran, so
  over-reading costs at most a refusal, while a reader of node's own option boundaries would miss a real filter wherever
  it had a gap. A filtered run it can read no count from is refused as well, an unread count being no count of zero, and
  says which of the three reads it has none from: a run that named its own `--test-reporter` in place of the one that
  counts, a run that wrote no count at all, and a run no file of which left a count, which is `--test-isolation=none`, a
  file selection that matched none, or a file registering no case, as one left without its test block does — the other
  half of the same blindness.
  Either refusal reaches [the run summary](contributing.md#build-and-check) as the budget's does, with its own `ℹ fail 1`
  so the counts show no pass, and the reason there is `the tests passed and a check of the run failed`, which names no
  one check because the lines above it do. That page calls the budget its example of such a check, and these are the
  others.
  These two refusals are one rule read in the same minute, because a proof mutates and then runs the filtered case: an
  edit that changed nothing and a filter that selected nothing both let a tool answer with confidence about nothing, and
  both end up quoted in a pull request body. `mutate.mjs` refuses a check that is a bare `node --test` with a name
  filter for that reason, rather than carrying a second copy of the count.
- After a write, a script that edits several files included, re-read what was written and check that it holds
  what was intended before reporting it done.

## Spend processes on what they prove

- Import `../scripts/test-state.mjs` first in a test file. Keep state, homes and repositories disposable.
  Use the smallest independent fixture. Vary inputs in memory rather than rebuilding the same repository
  for each row. Reuse an existing helper before adding setup, a wrapper or another layer of fixtures.
- Prefer a direct function call, [cliCall](test-processes.md#commands-in-the-tests-process) or
  [hookCall](test-processes.md#hooks-in-the-tests-process). Keep real Git for history and trust decisions,
  real refusal and handover paths, and real processes for entry points, stdin, signals and exit behaviour.
  Keep [deadline tests](test-processes.md#load-independent-deadlines) on the clock they test.
- Compare like runs with the same cases and loop counts. Check Git calls **and** total direct starts in
  the [process table](test-processes.md#child-process-budget). Moving work to descendants hides it from
  the counter; it does not save work. Spare budget is not a reason to repeat setup.

## Explain each new or reworked call

If a cheaper test would lose evidence, put a standalone `// process-proof:` comment immediately above
the call. Name the observation the process makes possible, not boilerplate such as “needs Git”.

```js
// process-proof: the staged paths must still be empty after the refusal.
assert.equal(r.git('diff', '--cached', '--name-only'), '');
```

Give each site its own line and reason. Empty, inline, distant or shared markers and repeated reasons
after trimming among changed sites fail. A reviewer checks the reason, including how often the call runs.

Run `npm test -- test/test-process-growth.test.mjs` after committing. The guard reads **committed** test
modules under `test/`, including helpers and itself. A report of flagged call sites opens with the commit
it judged, `Committed tests at <commit>, not the working tree`, and the sites beneath it are that commit's lines: a
session that has already removed a flagged call, or has not yet committed one it added, is reading a verdict about
another tree. Locally it compares HEAD with the merge base with
`refs/remotes/origin/main`. GitHub Actions compares the checked-out commit with its first parent; a pull
request needs a merge commit. Push and release check the latest commit only, not the event SHA or dirty
version files. Missing history or an unreadable input fails the check, and such a run opens with that
failing read and names no commit: it never gets as far as the report. A checkout without the history the
running mode asks for fails before it reads any module, which locally is a merge base with
`origin/main` and in Actions HEAD's first parent, both parents for a pull request. Keeping that history is
what lets the guard go on to the modules, where a module's own read can still fail after it has read others. Run the focused test explicitly when
the changed-test selection omits it.

The guard checks added lines where a token starts, from the callee through the closing parenthesis,
including in multiline arguments. Review edits confined to the interior of a single multiline string
or template segment by hand. Blank and comment-only lines do not count. It recognizes `spawnSync`, `spawn`,
`execFileSync`, `execFile`, `execSync`, `fork`, `git`, `.git`, `runGit`, `runProcess`, `runFixture`, `routeRepo`,
bare `repo(t, …)` and calls to simple same-file arrows that directly return a child launch.
For a bare call, a local arrow takes precedence over a same-named launcher in another block.
The guard matches names, not a call graph. Review `exec` by hand: regular expressions and callbacks
share the name, but the runtime budget still counts child launches. Also check aliases, indirect helpers
and growth in tables or loops that leave the call unchanged.

## Checks a change takes away

Replace a named block of a test file by its own text, not by a range. A slice from one anchor to another
takes every check that sits between them, silently and without a failing run: the suite still passes,
because what is gone is coverage rather than behaviour. Where a slice is unavoidable, read what the range
spans before writing over it.

`test/verification-loss.test.mjs` counts the assertion calls and case declarations of every `test/**/*.mjs`
module the change **modified or changed the type of**, at the head and at the commit the change is read
against, the two commits `test/test-process-growth.test.mjs` compares, and fails for a file that holds
fewer than before, naming the file and the drop. Which files those are comes from git's own change status,
so a file the change added or deleted is left out because git says so, and every surviving candidate has to
be in both commits' listings or the guard fails rather than passing it unread.

Nothing is asked for by path: `git ls-tree -r -z` names a commit's objects with each record ended by a NUL,
so a path that holds a newline stays one record, and `git cat-file --batch` is then asked for object ids,
which are hex, so its own records are unambiguous whatever the paths were. That is three git processes a
run, a listing a commit and one batch, so a mechanical edit across hundreds of modules costs the reads of
an edit across two. Only an entry the listing calls a regular file is read as source: a symlink holds a
destination that may read like a call, and a gitlink a commit of another repository, so a module replaced
by either holds no check at all.

A change that means to remove checks says so in the file's **opening comment block**, the run of blank and
`//` lines before anything else, a first-line hashbang allowed, on a line the change itself adds:

```js
// checks-removed: the three row checks became one deepEqual of the table
```

Nothing below that block is read, and the block ends at a line holding a lone carriage return, U+2028 or
U+2029, which end a comment for JavaScript inside what git counts as one line. Below it a `//` may be code,
fixture text or comment, and which of the three is not something a tokenizer settles for certain, so a
reason that was really a string would be a silent way to clear a guard that exists to stop a silent loss.
What the reason explains is lines the file no longer holds, which is what the head of a file is for. The
reason comes with the change: one already at the base belonged to an earlier one.

A module the change replaced at its path with a symlink or a gitlink holds no source, so it has no opening
comment block and no line that could carry a reason: the guard reports its whole count as lost, and that
path has no waiver at all. Consolidating two modules therefore leaves a regular file at the old path, one
that re-exports or re-runs the new one, rather than a link to it.

What it does not read is a stated residual, not a claim of completeness: a file the change renames, and a
check a case loses from a table of its own rows. It counts calls, so a case that trades three checks for
four weaker ones passes it; a reviewer still reads what the range spanned.

Like the process guard, it reads **committed** modules, so run it after committing, and its report opens the
same way, with `Committed tests at <commit>, not the working tree`: both say so from one place, since both
mislead the same way. A change under `test/` selects it through `testing.changedAlso`, and
`npm test -- test/verification-loss.test.mjs` runs it alone.
