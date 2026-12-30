# Test processes

How many child processes a test file may start, and how a test runs a command in its own process instead of starting one.
The rest of how the suite runs is in [contributing.md](contributing.md#build-and-check).

## Child-process budget

`test/child-process-budget.json` caps the child processes each test file may start, its `git` calls and its other
processes together, as the table after a run counts them: `{ "default": 300, "files": { "<name>.test.mjs": <count> } }`.
A file with no entry is held to the default. After a run whose tests passed, `scripts/run-tests.mjs` exits 1 when a file
that ran is over its budget, and names the file, its count, and its budget; a file that did not run is not judged.
The [run summary](contributing.md#build-and-check) repeats those lines last.
A budget file that cannot be read or has another shape fails a run whose tests passed too, and names the budget file.
Each file's preload logs the file's start as it loads, and a file whose start it cannot log fails there; its row of counts
it logs as the file exits, if it can. A file that started and left no row fails a run whose tests passed, named on stderr,
and so does a log the script cannot read, or one removed or replaced, folder and all, after a file started: the script
holds the log open from before the run, so it still sees the starts. A lost row never passes as a file within its budget,
and a run that selected no test file still passes.
Its `"other"`, of the same shape, caps the processes that are not git, such as a hook, the CLI, or a fake program: each costs
about 135 ms against 9 ms for a git call, so one budget for both would let a file trade the cheap kind for the dear one.
There is no budget on seconds, since one commit's time varies by more than half between runners.

Each entry is 1.5 times the largest count seen for the file, rounded up to the next 50, and only a file above 300 has one.
An `other` entry is 1.5 times that count, rounded up to the next 25, and only a file whose entry would be above the default, 100, has one.
The counts come from one local run of the branch merged with main, since CI checks that merge, and from the pull
request's `Tests (Node N, S/6)` jobs with the budget on. A file's count is in its over-budget line, or in the table of
`npm test -- test/<name>.test.mjs`. The margin covers polling loops, such as the `ps` calls of `project-start-codex`,
and a machine with `claude` and `codex` on PATH, which runs more of `test/hosts.test.mjs`.

<a id="a-count-the-machine-moves"></a>
**A count the machine moves.** A file's count is partly a reading of the machine it ran on, through polling loops and
the hosts it finds, so the largest count seen is taken from a loaded machine too, not from the quietest run. What the
machine no longer moves is the questions the plugin keeps git's answers to. It asks git the same few many times and
keeps each answer for the process ([git-answers.mjs](../plugins/aidrian/lib/git-answers.mjs)), and keeps one only when
no file or folder the answer was read from was written while git ran.

Git finds a repository by climbing from the folder it was started in, so for a folder in no repository, as a fixture
project is, that climb reaches the root through folders the rest of the machine shares, among them the temporary folder
every test file's own state folder is made in. **Two** answers survive a write in one of those while git ran, each held
to the bytes a folder with no repository gives, with nothing on stdout:

- git's own report that it climbed as far as it goes and found no repository, and nothing it said beside it.
  `NO_REPOSITORY` holds both reports git makes of that climb, the one that reached the root and the one that stopped at
  a mount point, which is what a machine whose temporary folder is a mount of its own gets.
- a config key that is nowhere, exit 1 with nothing on stderr, from a read git runs outside a repository too, which is
  every form but `config --local`. A repository standing above for that moment could only have added a key, never taken
  one away, so a miss under more config files is a miss under these.

Every other answer still turns on when those folders were last written. Among them the exit 1 of a read git refuses
outside a repository, such as `ls-files --error-unmatch`, whose 128 against 1 is how the harness reads whether a machine
may follow a team default; and anything git said beside the answer, since a repository of the moment is what it would be
about. **Which** folder each one is, rather than when it was written, is evidence for every answer, so another folder
put in one's place, or a filesystem mounted over one, still ends a kept answer.
What the config exception gives up is a folder above the user's config moved aside and back while git ran, which hides
the file without changing it or its own folder. No layout is protected from that as such: these times are of the folders
git climbed **from the call's own folder**, so they cover a config only where it happens to sit above that one, and a
config under the user's home read from a checkout elsewhere never was. The exposure is uniform now rather than a matter
of where the folder sits.
In a repository nothing changes at all: the climb stops at the checkout's own root, so the folders it covers are the
checkout's own.

Git says what it found in the language of the shell it ran in, and the rule above reads it in English, so under another
language a file keeps fewer answers and starts git for each one it lost. Its count, and so its budget, would follow the
shell it ran in. `scripts/test-state.mjs` therefore asks git in `C` for every test file, as it clears the git variables
a shell carries and for the same reason, and `test/test-state.test.mjs` holds it to that from a shell carrying a
translated locale.

Before that rule every answer in no repository was lost to a write above, which made a file's count a reading of the
machine's load rather than of the file. What a count costs is read by running `test/config-guard.test.mjs` alone with
`TMPDIR` set to a folder of its own, against the same run under the machine's own temporary folder. That folder goes
**outside** the machine's temporary folder and outside every checkout, under the session's own state folder for
instance: one inside the temporary folder still has the shared folder above the fixtures and reads the same churn the
run is meant to exclude, and one inside a checkout puts a repository above them, which is another climb altogether.
On one 11-core machine, by the highest 1-minute load average each run itself reported:

| cache | what is above the fixtures | 1-minute load | git calls | seconds |
| --- | --- | --- | --- | --- |
| before the rule | a folder of the run's own | 21.90 | 313 | 28.1 |
| before the rule | the machine's temporary folder, written in | 54.41 | 3362 | 180.9 |
| with the rule | a folder of the run's own | 29.56 | 316 | 30.1 |
| with the rule | the machine's temporary folder, written in | 53.25 | 318 | 66.9 |

With nothing shared above it the file costs about 315 either way, which is what the file itself is worth. Under the
machine's own folder, while other processes make and remove folders of their own in it, the rule before this one paid
3362 for the same work and this one pays 318. Set `TMPDIR` that way to read what a file costs, since a count taken under
the shared folder reads the machine as much as the file; this file's entry is 1.5 times the 325 it starts there, its 318
git calls and its 7 others together as the rule above counts them, rounded up to the next 50. Read `uptime` beside every
count even so: the seconds still follow the machine, as the rows above show, and processor load alone costs no
answers — only writes in that folder do, which is why the rows name both.

A file over its budget has two ways out. Run its commands and hooks in the test's process
([Commands](#commands-in-the-tests-process), [Hooks](contributing.md#hooks-in-the-tests-process)), or add or raise its entry, by the
same rule, in the same pull request, and say why in the pull request's description. A lowered count may lower its entry the same way.

## Where a case bounds processor time

There is no budget on seconds, and this adds none: a case that bounds processor time carries its own constant, with the
derivation beside it. Borrow the margin above as an analogy only, since the reason for having no seconds budget is the
reason such a constant needs a wide one.

`test/stop-transcript-cost.test.mjs` is the case that has one. Identical code measures 1.60 to 2.15 s of user plus
system time on Node 24, 1.99 to 3.21 s on Node 26, and 2.49, 3.50, 4.90, 5.00, 5.16 and 5.32 s on Node 22, which alone
runs with `AIDRIAN_TEST_GIT=real` so its siblings in the shard spawn real git: a 3.3-fold spread on one commit, against
which an earlier 5 s constant taken from one machine failed three of those six samples, `main`'s by 0.077%
(run 52348004314 at `86a97db93`, 5,003,869 µs). Ten seconds is 1.5 times the slowest sample, rounded up, and 1.9 times
it, because those six were collected from runs picked for failing and so sit in the tail. Re-derive it from the
diagnostic line the case prints on every `Tests (Node N, S/6)` job, never from a local run alone.

A 300 MiB parse is bound by memory bandwidth, which a neighbour on the runner spends and the kernel charges back as
this process's user time, so a constant that wide bounds only gross per-byte cost. What the case claims more narrowly
it counts instead, and the counts are identical on every runner: the bytes its descriptor reads pin one forward pass
([the file-backed Stop](hooks.md#review-loop-check)), and the `JSON.parse` counts of
`test/stop-transcript-cost.test.mjs` pin which fold walked the session.

## What a run did not run

A skipped case is no pass, so the run summary ends with a `Skipped:` line that counts the skipped cases by class:
one this run turned off, such as a host case under `AIDRIAN_SKIP_HOSTS=1`, apart from one whose host is not installed,
apart from one the machine itself cannot meet, and from any other reason, which is named by its file instead. A skip
reason carries its class's tag, `off:`, `unavailable:`, or `requires:`, which `scripts/run-failures.mjs` exports as
`SKIP_OFF`, `SKIP_UNAVAILABLE`, and `SKIP_REQUIRES`; write a new skipped case's reason with the tag of its class.

- `off:` is a choice this run made, so another run of the same checkout can take it back.
- `unavailable:` is a host the harness drives that is not installed, such as `opencode is not on PATH`.
- `requires:` is a prerequisite of the machine that no setting of the run can turn on: a platform, a kernel feature, or a
  toolchain, such as `requires: macOS` or `requires: python3 with termios.tcsetwinsize`. It is neither of the other two,
  so it had no class and fell to another reason until it got one.

An untagged reason counts as another reason and its words stay out of the summary, by the rule on messages in that file.
So does a **boolean** skip, such as `{ skip: process.platform !== 'darwin' }`: it carries no reason to read, so the
summary gives it no class and invents no words for it, and counts it by its file among the other reasons. Write the
prerequisite as a tagged string instead, which node still reads as no skip when the platform matches, and the summary
names it:

```js
test('timeout stops the private PTY group including a descendant', { skip: process.platform !== 'darwin' && `${SKIP_REQUIRES}macOS` }, t => {
```

`test/skip-tags.test.mjs` holds every gate of this suite to that: it reads the test sources for a `skip:` option and a
`t.skip(...)` call, fails on one whose reason carries no class, and checks that the words the sources write come out of
`formatSummary` under their own class. A file whose cases share one gate writes it once, as `WITHOUT_POSIX` or
`without(shell)`, and a gate that holds both a choice of the run and a prerequisite of the machine, such as
`AIDRIAN_TEST_GIT=real` beside Windows, gives each its own tag. The check reads a gate from the line it starts on, so a
gate split across lines, or written with a literal `'requires: '` rather than the exported tag, reads as untagged.

A run that skipped nothing prints no such line, so the line only ever reports an absence the run really has: a run whose
host cases all skipped never reads as host coverage.

## Fixture git calls

A test makes its repositories with plain `git` calls, and `scripts/quick-git.mjs`, which every test file's preload installs,
answers the common ones in the test's process: `init -q`, `add`, `commit -q -m`, `rev-parse <ref>`, `remote add`,
`update-ref` of a remote branch, and `config` of an identity. It writes what git writes, and `test/quick-git.test.mjs`
holds the two to the same ids, index, refs, logs, and config. They count as no child process.

Any other shape starts git: another option or setting, a hook, an ignore rule past plain names, an attributes file, a linked worktree, a call
from a subfolder, a set date, or a fake `git` on `PATH`.
A `GIT_` variable the helper does not know starts git too, so the preload deletes every one the shell carries,
such as the `GIT_SEQUENCE_EDITOR` a developer's shell often sets (`scripts/test-state.mjs`).
Without that, every plain call in the file would start git, and a count taken in that shell would be hundreds
above the same file's count on a runner.
A test that needs such a variable sets it itself, and pays the git calls of the calls it covers.
So write fixture calls in the plain shape, and add a shape to the helper only with its case in that test.

The code under test has its own reads, known by the settings each of them carries (`lib/git.mjs` `GATE_CONFIG`), and
`scripts/quick-reads.mjs` answers the plain ones at the top of a plain repository: where the repository is, what a full ref name or commit id
names, a file or the names at a commit, and a remote or its URL. How commits are related stays git's, as
[test practice](test-practice.md) asks. Every write the code under test makes runs git, and
so does a read that git answers with a message, or one of packed objects or a linked worktree. The same test compares each with git.

`AIDRIAN_TEST_GIT=real npm test` sends every call to git, and holds no file to its budget. CI runs Node 22 that way,
so a difference between the helper and git fails there: when a test passes locally and fails only on Node 22, run it so.

## Scripts a test writes

macOS checks an executable file the first time it runs: about 300 ms for a new one-line script, against 9 ms for each
later run. So on macOS `scripts/quick-scripts.mjs`, which every test file's preload installs, writes a fake program, an executable `#!/bin/sh` or node
script named `git`, `gh`, `claude`, or another name on its list, as a link to a file in `scripts/known-scripts/`, with the script's text beside it in `.run/`. The path, its
arguments, `$0`, and its exit status stay the same. Write such a program with `writeFileSync` and `{ mode: 0o755 }`, or `chmodSync`, outside any repository, and add a new
program's name to the list. Every other executable, such as a git hook or a fixture's script, is the plain file the test wrote.

Linux has no such check, so CI runs every script as written. `AIDRIAN_TEST_SCRIPTS=real npm test` does that on macOS.

## Running issues without an attempt clone

Only stop-action decisions (including catch-up) and direct feedback ingestion opt in to `test/project-drop-fixture.mjs`.
Each gets a fresh `runFixture`, including the main repository, bare remote and initialized run. `startHeld` files
the child's floor, mark and start record without calling a host. The ledger lock covers the reservation and
running transition together, then the settlement of that claim. The child never gets the driver's mark.
Stop tests can run only the child's `stop-action launch ENG-1`, with or without `--catch-up`. Feedback tests
call `ingestFeedback` on a fresh read, never a substitute for the driver's wait.

The failed-job rerun through its cap and the driver's wait through the printed feedback line and record start
the issue in a real attempt clone. They check the same persisted rows, identities, paths, guarded folders and
session chain as the lighter setups, plus the fixture host start and its passed confinement proof. The lighter
setups check for no host call, checkout or confinement claim before and after use. Negative controls change one
fact on a copy of the observations, or try a forbidden command or session before any delegation.
Keep full starts for grants, roles, launch and auto-merge gates, result handovers, waits, permissions, settlement
races, sweeps and restarts. A case needing more than the two narrow operations keeps the full start by default.

Compare `npm test -- test/project-stops.test.mjs test/project-feedback.test.mjs` before and after with the same
fixture-home reads, Node, environment and concurrency. Match all cases and loop counts. For each timed row compare
direct Git calls and Git plus other starts: removing 24 stop and 10 feedback launches and attempt clones should
save at least 72 and 30 respectively in **both** counts. Account for other starts separately. The table excludes
descendants, so moving work to a child is not a saving. These two files do not measure suite speed.

## Commands in the test's process

`bin/aidrian` starts `lib/cli.mjs`, which sets the process's exit code to `await runCli(argv)`, its export that holds
the command table, the usage, and the error handling. It runs the command unless a switch that only test code sets is
on: `test/cli-in-process.mjs` sets `Symbol.for('aidrian.test.cliInProcess')` on `globalThis` before `lib/cli.mjs` loads,
so importing it exposes `runCli` without running a command. The switch is never read from the arguments or from how the
module was started, so a run that misses the check still runs the command. A test runs a command with
`await cliCall(args, { cwd, env })` (`test/cli-call.mjs`), which calls `runCli` in the test's own process and returns
spawnSync's `{ status, stdout, stderr }`, without starting a node process for each call. It swaps in the call's folder and
environment, keeps what the command writes to `process.stdout` and `process.stderr`, and starts and ends the call with no
stopped git call and no clone anchor, as `hookCall` ([Hooks in the test's process](contributing.md#hooks-in-the-tests-process)) does; afterwards the folder, the environment, both writes, and
`process.exitCode` are as they were, whether the command returned or threw. Calls run one at a time, and a second call
while one runs throws. An error `runCli` does not handle reaches the test, where a process prints it and exits 1, and a
command that calls `process.exit` throws to the test instead of ending the test run. A write from outside the call,
such as the test runner reporting an earlier test, goes to the stream as before. A command that reads stdin, with
`readFileSync(0)` or `readFileSync('/dev/stdin')`, reads the call's `input`, text alone, once, and nothing after, as from a pipe. With none it throws to the test: the test
runner's stdin never closes, so the read would hang the file until CI stops it. `cliCall` swaps `fs.readFileSync` for the call and back, with
`syncBuiltinESMExports` so a module's own `import { readFileSync } from 'node:fs'` sees both swaps.

A helper many tests call without `await`, such as one that gives a project's state folder, uses
`commandCall(args, { cwd, env })` (`test/command-call.mjs`): it calls the command's own `run`
and returns the same result at once. It holds the two synchronous commands it runs, and it is not `runCli`, so
a test of bad arguments or of the command table uses `cliCall`.

Each command's module is imported once per test file, so a cache it keeps lasts across calls, where each process run
started fresh: `codexAvailable` (`lib/review/reviewers.mjs`) asks once whether Codex runs here, `guardedMain`
(`lib/rules/main-checkout/checkout.mjs`) reads each folder's guarded main checkout once, and `rootsOf`
(`lib/rules/main-checkout/directory-change.mjs`) each folder's checkout roots once. A test that changes what one of
them reads between two calls keeps a process run.

A test still runs `bin/aidrian` as a process where only a process shows the behaviour: exit timing, a signal or `timeout` it relies on, a deadline it measures, what
the test preload records about the processes a file starts, or output a child writes straight to the terminal's
descriptors. Keep at least one process run for each command a file tests, so the command's own entry stays tested;
a command the file only touches in passing, such as a row in a table of config errors, needs none.
