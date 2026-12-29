# Writing and reviewing tests

Start with the failure a user would notice. Run the smallest case that reproduces it before the fix,
then run the same case after it. Record the command, the wrong result and the corrected result.
A setup error is not proof of the bug. A skipped case, an empty selection or a missing measurement
is not a pass or a measured zero.
Attribute the failure before it counts: read why the case failed, and shape the fixture so only the guard
under test can decide it. A case can fail for a missing import rather than for the behaviour, and it can pass
with its guard removed because something else refused the same thing — a write-boundary case seeded the limits
exchange and sent its reading within the same millisecond, so the rule that keeps the newer reading turned the
write away and the case passed either way.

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
- After a write, a script that edits several files included, re-read what was written and check that it holds
  what was intended before reporting it done.

## Spend processes on what they prove

- Import `../scripts/test-state.mjs` first in a test file. Keep state, homes and repositories disposable.
  Use the smallest independent fixture. Vary inputs in memory rather than rebuilding the same repository
  for each row. Reuse an existing helper before adding setup, a wrapper or another layer of fixtures.
- Prefer a direct function call, [cliCall](test-processes.md#commands-in-the-tests-process) or
  [hookCall](contributing.md#hooks-in-the-tests-process). Keep real Git for history and trust decisions,
  real refusal and handover paths, and real processes for entry points, stdin, signals and exit behaviour.
  Keep [deadline tests](contributing.md#load-independent-deadlines) on the clock they test.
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
