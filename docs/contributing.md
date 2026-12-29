# Contributing

Read the [working agreement](working-agreement.md) first. See the [repository map](architecture.md),
[test practice](test-practice.md) and [installation guide](../README.md#install).

## Build and check

```sh
npm ci
make hooks       # once per clone, run by the Human in the main checkout: the hooks in .githooks/
npm run build    # after editing plugins/aidrian/agents-src/<group>/, providers/, agent-addons/, or hooks/hooks.json
aidrian test changed  # before a push: the test files closest to the change
npm run check    # npm run check:static && npm test, what CI runs on a pull request and on main
```

In a checkout where `npm ci` has not run there is nothing to run the rest against, and `npm run check` says so in its
first command: the [vendored-parser](working-agreement.md#rules-for-every-change) check names that step and reports
nothing about the copy, since not a byte of it was read. It runs first for that reason — `scripts/build.mjs` reads a
devDependency at module scope, so with it ahead the run ends on Node's own loader trace instead, which names no step.
A task worktree under `.worktrees/` resolves the main checkout's packages, which serve it only while they match its own
pins: a branch that moves a dependency needs `npm ci` of its own, as do a clone and a worktree that resolves none above it.

`npm run check:static` is everything but the tests: the vendored-parser check, the generated-files check,
`aidrian check` on the example and on this repository, `npm run lint`, the version check, and the code-shape scan.
For each of Node 22, 24, and 26, CI runs it
as `Static checks (Node N)` and the tests as `Tests (Node N, 1/6)` to `Tests (Node N, 6/6)`, a sixth of the test files
each, every file whole in one shard and held to its [budget](test-processes.md#child-process-budget) there. Each of those jobs
that passes uploads a record of it, `passed-tests-nodeN-shardS` or `passed-static-nodeN`. `Check (Node N)`, the required
check, passes only when every one of those jobs passed and it finds every one's record: a matrix job's result can read
success when one of its jobs was cancelled before a runner took it, so a missing record fails the check instead.
A record is kept 30 days, the time GitHub allows a rerun in, so a partial rerun of the failed jobs reuses the records
the jobs that passed earlier left. `test/ci-workflow.test.mjs` holds the list the check looks for to the jobs' matrices,
and each record's retention to those 30 days.

Before recording success, `Tests (Node 24, 1/6)` also downloads the official OpenCode 2.6.6 Linux x64 baseline archive,
checks its SHA-256 before extraction and runs the package registration test separately, independent of file sharding.
CI requires the named test's TAP success line without a skip or TODO directive. Node can count the file itself
as a pass when no test matches, so the pass count alone cannot prove registration.
No credential and no model turn is needed: the test loads the plugin as a package from an isolated config and reads the
bridge's own setup trace. It is the only host case CI runs: no job installs Claude Code or Codex, so their cases report
as a host that is not there ([what a run did not run](test-processes.md#what-a-run-did-not-run)).

Push a change once its touched tests pass, and let CI run the commands of `npm run check`: a full local run on a loaded machine once
held a fix back for two hours. Run it locally only when CI cannot, once, before marking ready.
A claim that the selection misses a test is no reason to run the whole suite instead: `aidrian test changed --list`
says what it selected and [`testing.changedAlso`](config.md#testing) which tests a changed path adds, so read both
against the change at hand, not an earlier session's note: one lane spent 137 minutes on local full suites for a gap
`changedAlso` had already closed.

`test/repository-contracts.test.mjs` holds the checks of every tracked file, such as the names no file may hold. No changed
file's name leads to it, so keep it to about a second: it is the file [`testing.changedAlso`](config.md#testing) can add to every change.

For **advisory local feedback** while editing, run `node scripts/local-feedback.mjs plugins/aidrian/opencode/call.mjs`.
Put `--list` before the paths to preview the selection. Supply explicit repository-relative paths: top-level
`test/*.test.mjs` files run directly, and `.mjs` sources anywhere under `plugins/aidrian/` select top-level tests
by matching lines of text such as `import { name } from '../plugins/aidrian/lib/example.mjs';` or
`import '../plugins/aidrian/lib/example.mjs';`. Indentation and trailing `//` comments are allowed.
Examples in block comments or template literals can select extra tests. Multiline imports, inline block comments,
indirect imports, generated code, runtime loads and other edits can go untested.
Use exact paths without links, `./`, `..` or repeated separators. An unsupported input or one with no matching
text stops the entire request with exit 2.
Only executed cases provide evidence. Keep `aidrian test changed` before pushing and the full CI checks.
This repository opts into [push first](hooks.md#push-first) and the [check-run record](hooks.md#check-runs):
`.aidrian/config.json` sets
`"testing": { "fullSuite": ["npm run check", "npm test", "npm run test", "node scripts/run-tests.mjs"], "pushFirstMinutes": 5 }`,
since `npm test` and the script behind it run the whole suite here too. So a session's `npm run check`, bare `npm test`,
or bare `node scripts/run-tests.mjs` is refused while the pushed branch lacks a commit older than 5 minutes, and a `## Tests run` line that says one of them passed needs a finished run of it.
With `env -C`, write a literal absolute path: a run in a variable's folder supports no line.
`npm test -- <files>` runs only those files, and push first leaves it alone. `testing.changedAlso` names the tests
that read a whole folder, so no changed file's name leads to them. `testing.changedLimit` is 40: when a change touches
more test files than that, `aidrian test changed` keeps the closest 40 and leaves out the rest, and says how
many it left and that `--all` runs them: in the run line on stdout, and on stderr under `--list`, whose stdout is the
file list alone. It names each of them too, one per line, in a block on stderr in both forms, so a capped run says
which test it did not exercise and never stands as evidence for one it left out.
The ones the change edits and the `changedAlso` ones count toward the 40 and are always kept, even past it,
and so are the ones of the change the unpushed part also selects, so the 40 are never spent on an already-pushed commit's
tests ahead of the next push's.
A file not named as a test is always kept and does not count. Where CI does not run the whole suite on the push, such as on a branch with no pull request or a pull request with a
merge conflict, run `aidrian test changed --all`.
`requires.aidrian` asks for 0.168.0, the first release that reads the limit; an older installed plugin rejects the config,
so a session on one sees this command fail on the config rather than run, and updates the plugin before trusting it.
With no `--base`, the change is the checkout's net difference from where the branch left `origin/main`, so a commit it
already pushed counts, while a file one commit edited and a later one restored does not, with `--all` either.
Each run names the commit it compared against: pass `--base` only for a change against something else.

For a non-code file under `plugins/<package>/`, changed-test selection recognizes both the full repository path
and its bare or `./` package-relative spelling, such as `./agents-src/coordination/orchestrator.md`, at a lexical boundary.
A longer path component or filename, including Unicode continuations, or another package's qualified path does not
match. An agent's basename alone does not select a consumer; a fixture in a test folder keeps its separate basename
matching, including after a slash. This is literal path matching, not evaluation of JavaScript path construction;
tests that name no input path still need `testing.changedAlso`.

`npm test` and `npm run check` run the suite through `scripts/run-tests.mjs`, which runs `node --test` with its arguments
and passes the runner's output through. After the run it prints on stderr the ten test files that took the most time,
each with its seconds, its `git` calls, and its other child processes, and a line of totals summed over every file that ran, one shard's in CI:
the numbers a change to the suite's time moves. The counts cover the processes a test file's own process starts:
a command or hook a test starts counts as one, and the processes it starts in turn are not counted.
The last lines on stderr are the run summary: for each failing file its first failure, by its line in the source, its
error class, and the cause of a failed command, such as `(disk full)`; what the budget check found; and `Result: exit N` with the reason.
It is at most 32 lines and 4 KB, so `tail -40` of a [saved log](test-practice.md#keep-the-evidence-of-a-run) shows all of it. It holds no error message, argument, or output, which can carry a
secret or a private path: read those above it. When only the budget check fails, the summary adds `ℹ fail 1`, so the counts show no pass either.
A run that names its own `--test-reporter`, in its arguments or `NODE_OPTIONS`, keeps that output alone: its summary names no failing file, only the
budget check and the exit status.
A file run alone, `node --test test/<name>.test.mjs`, still works the same way, with no table or summary.

The runner inherits standard input and output and retains no output file: follow the
[private log rule](test-practice.md#keep-the-evidence-of-a-run) when saving a run.
Immediately before the final summary, `Machine load:` reports the maximum observed one-minute load average
and available parallelism. It samples at start, every second during the run, and at exit, so an earlier
sample survives a quieter finish. This is machine-wide context, not a measure of a particular test or
proof that sibling suites caused a failure. Sampling can miss peaks; a low value proves no absence of
contention, and there is no universal overload threshold. On Windows the line labels the load average
unavailable, rather than reporting Node's zero placeholder, and still reports available parallelism.
No registry, lock, retry, persistent evidence or changed exit
status is introduced. Investigate the named failure rather than treating load as a waiver.

To hold a long run back until the machine is quiet, run `node scripts/wait-for-quiet.mjs`. It looks for a `npm test` or
`node --test` process every 30 seconds and returns once there is none, and gives up after 30 minutes naming what still
runs, exit 1. `--once` reports instead of waiting, and `--interval` and `--timeout` take seconds. Use it rather than a
wait typed onto a command line: such a wait, as `pgrep -fl "npm test|node --test"` is, carries the words it looks for in
its own arguments, so two of them count each other and neither ever reaches zero, which once stood two lanes off for
about an hour. The script is a file run by path for that reason, gives `ps` no pattern at all and matches in its own
process, and counts a row only when the program it runs is `node` or `npm`, so a shell or a `grep` that merely holds the
words is no test run (`test/wait-for-quiet.test.mjs`). It judges each visible process row on its own and reads no
checkout and no working directory, so an `npm test` or a `node --test` anywhere on the machine counts, another
repository's as much as this one's: that is the point of waiting on a machine rather than on a branch, and it also means
another project's suite can hold the wait to its timeout. It reads a row's program as its first word, since `ps` gives
no boundary between a program and its arguments, so a space inside the program's own path can lose the row: of
`/Volumes/Dev Tools/node/bin/node --test test/a.test.mjs` the first word is `/Volumes/Dev`, which runs nothing it knows.
Of `/Volumes/node tools/bin/node --test test/a.test.mjs` it is `/Volumes/node`, which counts, since it ends in `node`.
Where the space falls decides it, so a lane whose only run is under such a path may be told the machine is quiet. Those two rows are all it knows, and it knows them wherever they are:
a wrapper is seen through the rows of what it starts, never through its own. So `npm run test:<name>`, `pnpm test`, or
`make test` counts from the moment it has a readable `npm test` or `node --test` of its own below it, and not before — a
`make test` whose `npm test` drives Jest counts by that `npm test` row, though no `node --test` ever appears, and what
the suite under it runs changes nothing. A wrapper that puts neither row on the machine is invisible to it, however
many tests it runs, and so is every other load, such as `npm run build`, a compiler, or a container build, for which
the load average above is the signal. A quiet machine is a courtesy to the other lanes, never a precondition of a run:
nothing waits on it.

When `CI` is unset or empty and Node reports more than three available hardware threads (`os.availableParallelism()`),
the script defaults to two test files at a time, including for selected files and local shards. This limits contention
but can make a run take longer on an idle machine. The limit applies per invocation, not across simultaneous runs.
Otherwise Node keeps its default, including when `CI=false` (a nonempty value). To override either default, pass
`--test-concurrency=N` or `--test-concurrency N` before the files, for example `npm test -- --test-concurrency=1 test/run-tests.test.mjs`.

`make` lists the same tasks.

A change under `plugins/aidrian-claude-mod/` also passes `claude plugin validate plugins/aidrian-claude-mod` and
`claude plugin test plugins/aidrian-claude-mod` before a push. CI does not run them, so they are the local gate for
the [Claude mod](claude-mod.md).

Every test file imports `scripts/test-state.mjs` first, and `test/test-state.test.mjs` fails on one that does not.
It gives the run its own state folder, temporary folder, and fake `gh`, so a file run alone, `node --test test/<name>.test.mjs`,
writes no fixture lesson or state folder into this machine's own state folder.

Direct test calls that read unattended marks or chain floors pass a fixture `home`, such as `home: TEST_HOME` from
`test/fixtures/test-home.mjs`. The guard in `test/unattended-mark.test.mjs` scans top-level `test/*.mjs` files,
including helpers, for listed reader names followed by `(` and checks the same line for `home` shorthand or
`home: value`. It does not follow aliases or indirect calls, join multiline calls, or check the value.

Real gate and hook handlers can also read the account's own state, both in process and when spawned.
Neither `HOME` nor `XDG_STATE_HOME` redirects that lookup. Use direct calls for reader tests and keep
[real script runs](test-processes.md#hooks-in-the-tests-process) for entry points and process behaviour.
A probe script that runs a hook or a command by hand takes the same preload: `node --import ./scripts/test-state.mjs probe.mjs`.
The hooks in `.githooks/` keep the private words of `.banned-terms.local` out of commit messages and branch names,
and refuse a commit in the main checkout, one that newly stages a git-ignored file, or one that adds a conflict marker ([Commit guard](hooks.md#commit-guard)).
`make hooks` sets `core.hooksPath` to the main checkout's `.githooks` by absolute path, so git runs them for a commit
made through `GIT_DIR` or `--git-dir` from another folder too, and every worktree runs the main checkout's copy.
A clone set up with the earlier relative `.githooks` reruns `make hooks`. Agents are denied setting `core.hooksPath`.

`npm run check` fails when:

- a generated agent is stale, or edited by hand;
- `plugins/aidrian/opencode/routes.generated.json`, the hooks the OpenCode bridge runs, is missing, stale, or edited by hand,
  or `hooks/hooks.json` holds a hook it cannot run: one other than `node "$CLAUDE_PLUGIN_ROOT/scripts/<name>.mjs"`
  followed by `--flag` arguments, one with no positive `timeout`, one with a field besides `type`, `command`, and `timeout`
  or in a group with one besides `matcher` and `hooks`, such as `if` or `async`, or a matcher the bridge would read otherwise than
  Claude Code: none on a tool event, where `"*"` means every tool, or one with a comma or whitespace, where `|` separates names;
- the example's project folder, or this repository's own, is invalid;
- a test fails;
- a test file starts more child processes than its [budget](test-processes.md#child-process-budget);
- the branch changes the plugin version ([Versions](#versions)).

At the end of `npm run check:static`, `scripts/code-shape.mjs` lists on stderr the files of `plugins/aidrian/lib/` over 300 lines, the functions over 40,
and the nested ternaries, by the [default code style](../plugins/aidrian/skills/knowledge/references/code-style.md).
These are warnings, and never fail the check.

## A file's identity

Where the plugin asks whether two paths are one file, or keys what it read by the file it read, it compares the device
and the inode of a stat asked for `{ bigint: true }`. An inode is a 64-bit identifier and a `Number` holds 53 bits of one
exactly, so on a filesystem that hands out large identifiers two different files of one device round to the same
`Number` — 2^53 and 2^53 + 1 are such a pair — and a comparison of the rounded values takes them for one file, which this
plugin answers with a removal, a trust decision, and a guard's refusal. That filesystem is no hypothesis: on macOS the
sealed system volume's identifiers are past 2^53, where `/bin/cat` and `/bin/ls` are 34 apart and one `Number` stands for
both.

`node scripts/inode-identity.mjs` lists every read of a `dev` or an `ino` in `plugins/aidrian/`, each with the stat it
came from: `bigint`, `plain`, or `unresolved` — a value it could not trace to a stat of that file, which is not proven
either way. `test/inode-identity.test.mjs`
fails for any read that is not `bigint` and not listed in that file's `ALLOWED`, with the reason it stays — one site is,
the usage cache's, whose identity crosses a JSON file that holds no `BigInt`. The command knows no exception of its own
and exits 1 while any read it found is not proven exact, that site included, so the test is the check and the command is
the report.
Its exit 0 would say every read it found is exact, and nothing about one it cannot see, which its head names.
A test drives such a pair of inodes with `test/rounding-inodes.mjs`, which reports them at the stat, since a
volume a test can write to hands out small ones.

## What the tests hold

- The Claude Code marketplace lists `aidrian`, from `./plugins/aidrian`, then the optional Claude mod `aidrian-mod`,
  from `./plugins/aidrian-claude-mod`; the Codex marketplace lists `aidrian` alone.
  Both `aidrian` manifests have the same `name`, `version`, `description`, `author`, and `repository`,
  and the Claude mod's manifest has their `author` and `repository`.
- Every agent preloads the `knowledge` skill, and asks only for tags that skill lists.
- [Agents and skills](agents-and-skills.md) lists every agent and skill shipped, once.
  Its agent tables match the [group folders](agent-sources.md#groups) of the agent sources.
- No project-specific path leaks into the plugin.
- No tracked file names a person.
  The owner's GitHub name is allowed once in the copyright attribution in `LICENSE` and in the repository
  slug where needed for installation.
- Every agent and skill description fits in 160 characters. Hosts can exclude manual-only skills from implicit prompts.
- No skill, agent source, host add-on, or brief template asks for `git commit --amend`, which the amend rule refuses.
- Every host and tracker adapter passes the conformance suite, `test/adapters.test.mjs`, which iterates the registries.
- Shared code reads no host's variable and branches on no host's tool, past a list in `test/host-coupling.test.mjs` that can only shrink.
- Every `SKILL.md` fits in 7,500 bytes, because Codex cuts it at 8,000.
  A longer skill moves detail into `references/` files that `SKILL.md` names, with when to read each,
  and a skill with several modes keeps each mode in `modes/<mode>.md`, read once the mode is selected.

Locally, `test/hosts.test.mjs` checks the real hosts available on PATH unless `AIDRIAN_SKIP_HOSTS=1`. No model runs.
A case it skips names its class in the summary ([what a run did not run](test-processes.md#what-a-run-did-not-run)),
so the host evidence a run holds is read from what ran, not from its exit status.

- Claude Code validates the plugin and loads every agent, skill, and hook event.
- OpenCode 2 or later loads the package in an isolated home with `--standalone` and registers the bridge hooks.
- Codex installs every skill, lists manual-only skills in the explicit catalog, and shows implicit skills and agents in the project prompt.

## Model prices

The costs in the dispatch log come from price rows each host adapter owns ([Model prices](dispatch-log.md#model-prices)).
The `model-prices` skill, `.claude/skills/model-prices/SKILL.md`, says how to refresh them from each vendor's page
and open the pull request. It is a skill of this repository only, never shipped in the plugin.
`aidrian report health` names a model with no row of its own, and a table read over 60 days ago.

## Trying a branch

To try a branch in a real session before it merges, install the plugin from your checkout:
[Claude Code](providers/claude-code.md#from-a-local-checkout), [Codex](providers/codex.md#from-a-local-checkout).

### A live Claude Code run the session drives

A session can run a live Claude Code test of its own change, with no Human at the keyboard: it drives a second
`claude` through tmux, with the branch's plugin loaded and the installed one turned off. A live test is never handed to
the Human when this recipe can run it.

```sh
copy=$(mktemp -d)/aidrian && cp -R plugins/aidrian "$copy"
# Raise the copy's version, never the checkout's, so the run reads as a version of its own.
node -e 'for (const f of process.argv.slice(1)) { const fs = require("fs"); const j = JSON.parse(fs.readFileSync(f)); j.version += "-try"; fs.writeFileSync(f, JSON.stringify(j, null, 2) + "\n"); }' "$copy/plugin.json" "$copy/.claude-plugin/plugin.json"
tmux new-session -d -s try -c <scratch project> \
  "claude --plugin-dir $copy --settings '{\"enabledPlugins\":{\"aidrian@aidrian-harness\":false}}'"
tmux send-keys -t try '<the prompt that exercises the change>' Enter
tmux capture-pane -p -t try   # read the screen; repeat until the run settles
tmux kill-session -t try
```

The scratch project is a git repository whose `.aidrian/config.json` is committed: a worktree the run makes has only
committed files, so with the config left untracked its worktrees have none, and a knowledge route there reads `none`.

## Skill evals

`plugins/aidrian/evals/<case>/` holds behavior cases for skills, run with model calls, so not by `npm run check`.
Bash runs inside that temporary clone. Each case's `scaffold.sh` clones the committed HEAD into the run's folder and removes the skill under test, so the
baseline run without the plugin cannot read it. A case that needs a file HEAD lacks, such as the plan `plan-review-trigger`
reviews, keeps it in its own folder, and its `scaffold.sh` copies it in. A case about a consumer project, such as
`harness-setup-onboard`, builds the run folder from its own committed `fixture/` alone, and writes any `AGENTS.md`
and `CLAUDE.md` it needs from `scaffold.sh`, never `fixture/`. A case that needs lessons, such as
`lesson-triage-peek`, sets `state.dir` in the copy's config.json and `XDG_STATE_HOME` to folders in the run's folder,
then seeds them with `aidrian lesson add`, so seeding writes no inbox outside it; the run's own `aidrian lesson` commands
still resolve the plugin's inbox from the machine's state root. A case that needs persona audits, such as
`persona-audit-triage-confirm`, sets the same `state.dir` and copies the synthetic reports of
`test/fixtures/persona-audit/` into its `audits/` folder, with small images the Read tool opens for their screenshots, and gives the
project a small knowledge bucket: a product-access doc and an issue tracker kept as files, which needs no network and
which `persona-audit-triage-no-tracker` leaves out. `test/audits.test.mjs` runs those scaffolds, without a
model, to check they seed the run folder alone. A run's PATH can hold an installed plugin's `aidrian` before the
branch's; the [start hook](hooks.md#start-lines) then names the branch's by its path, so the run exercises the branch.
The `product-quorum-auto-start-*` cases share the fixture of `product-quorum-auto-start-off`, and their scaffolds copy it from the working tree,
so they run before a commit.
Every other case reads HEAD, so commit first. Then, from the worktree root:

```sh
claude plugin eval plugins/aidrian --case <name> --model <model> --no-publish --scaffold --trust-plugin --runs 1 --allow-tools Bash Write Edit
```

`--scaffold` runs the case's `scaffold.sh`; without it the run folder is empty. `--allow-tools` grants the tools a run may use:
without Bash no case reaches a command, and a case that writes a doc also needs `Write` and `Edit`. Add `--keep-temp` to keep each run's trace.
On macOS, the eval's sandbox can make Node's spawn of a bare `git` fail with EPERM when PATH holds a folder it denies.
Then `aidrian` reads no base, and a case on routing prints the rule `no-base`.
Put a `git` the sandbox can run first on PATH, such as `PATH="/opt/homebrew/bin:$PATH"`.

A case earns its place when it passes with the plugin and fails without it. Results go to `evals/**/results/`, which git ignores.

## Versions

Users receive a change only after its plugin's version changes on main: Claude Code and Codex install from main and
cache by version. OpenCode is the exception: an entry that follows `#main` gets a merge before its release commit
([OpenCode](providers/opencode.md#update)). A version change is a release, and only the release workflow, `.github/workflows/release.yml`, makes one.
Each plugin of the marketplace versions, tags, and releases on its own, and
[releases.md](releases.md) holds that workflow: the plugins it releases, its two jobs, a merge that lands while it runs,
a plugin's first release, and how a run is timed.

A pull request never changes a version, so two open pull requests never conflict on it.
`npm run check` fails when a plugin's version files disagree, and when the branch holds a version other than its merge
base with `origin/main` in any of them. A plugin new on the branch, with no version file at the merge base, is not a
version change: its files need only agree. Nor is a version file new on the branch, such as a manifest a host gains:
the check holds it to the plugin's other files. Main may release while a branch is open: the branch takes the new version
when it merges main, and need not before. Without `origin/main`, or on `main` itself, that comparison is skipped.

The commit subjects pick the level. Main takes squash merges, so each subject is a pull request's title, and the
`PR title` workflow fails a title that is not a Conventional Commit subject, such as `fix(hooks): let a hook pass`.

| Subject | Level | Example |
| --- | --- | --- |
| A `!` before the colon | major | `feat(config)!: rename the review keys` |
| `feat` | minor | `feat(review): cite focus` |
| Any other type, or no Conventional Commit at all | patch | `fix(pr-body): name the allowed path` |

The highest level among a plugin's subjects wins. While a version is `0.x`, a breaking change raises minor:
`1.0.0`, and any major release, comes only from running the workflow by hand with `level` set to `major`.
That input reaches `aidrian` alone: it forces aidrian's level, and releases it even when no aidrian commit is waiting.
Every other plugin releases in the same run at the level its own commits call for.

When a project's `requires.aidrian` should name a new version ([Plugin version](config.md#plugin-version)),
raise it after that release ships, in a later pull request: before the release, no plugin satisfies it.

To try a change in a local install, `npm run bump` raises aidrian's version in the working tree (`minor` or `major` as
an argument; patch by default), so the host sees a new version. Set it back before you commit: `npm run check` fails
until you do.

## Not included

- Trackers other than Linear. [Adding a host, a tracker, or a forge](providers/adding-a-host.md) says what each needs.
- Tool guards on [OpenCode](providers/opencode.md#limits) by default: the root Stop hook can request another turn, and the
  plugin option `sessionGuards: true` adds the tool gates and child Stop ([optional session guards](providers/opencode.md#optional-session-guards)).
- A band for Codex: the optional Claude mod, `aidrian-mod`, is a Claude Code mod alone.
