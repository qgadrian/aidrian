# Working-style recipes

Q7 of the `harness-setup` skill, and how the step 3 brief applies its answer.
The recipes are `<plugin root>/recipes/<name>.json`. The plugin repository's `docs/config-recipes.md` explains each key.

## The question

Ask it before the main-checkout guard question, whose answer hands-on sets, as one question with these four choices,
in this order. Claude Code's question tool takes at most four, so the solo recipe is a follow-up, never a fifth choice:

1. **Keep the defaults** (recommended until the project has used the harness): every decision asks, pull requests are
   marked ready and reviewed alone, and nothing merges unasked.
2. **Hands-on** (`hands-on`): the Human works beside each session. Sessions ask before each decision, the review loop,
   the ready mark, and a handoff. The most interrupting.
3. **Autopilot** (`autopilot`): the Human supervises several sessions from above. Sessions merge, decide reversible
   non-product calls, and hand off alone on Claude Code, and stop for product calls and extra review rounds.
4. **Full autonomy** (`full-autonomy`): no one watches. Sessions merge, decide, and continue alone, and an unattended
   run takes a safe default even on a security, critical-flow, money, or data-loss call. A security verdict, a
   critical-flow sign-off, and a hard product call in one of those classes still wait. On Codex, a handoff waits for a
   person to resume it.

Only when the answer is Full autonomy, ask one more question: does one person own the project, and should sessions
also run whole tracker projects with no one watching? Two choices, in this order:

- **No** (recommended unless one person owns the project and its default branch is protected with no bypass): the
  `full-autonomy` recipe.
- **Yes, solo** (`full-autonomy-solo`): full autonomy, and whole tracker projects run with the `project-autopilot`
  skill. `solo: true` turns the unattended machine switches on, on every machine that leaves them unset, so only
  auto-merge's switch is left for the local file, since a merge no Human attends rests on the machine's own word, and
  the team's `default` opts a machine in for attended sessions alone; and
  `projectRun.allow` lets a run start. Only for a project whose default branch is protected with no bypass.

## The session-guard question: OpenCode only

Q8 of the `harness-setup` skill. The choice sits on OpenCode's own plugin entry and not in `.aidrian/config.json`, so no
recipe sets it and setup writes it nowhere: the report prints the lines the Human applies.

It is asked in step 4, from the `aidrian check` this session runs after the last dispatch, and never in step 2. That
check runs with the project folder written, so it reads OpenCode's own config files and prints the OpenCode warning
whatever host this session is on. Step 1's check cannot: a project being set up from nothing has no project folder
yet, so that run stops at "no project folder at or above ...", prints neither clause, and names no install. A gate
reading step 1 would therefore skip every greenfield run, and, were it to ask the session's own host instead, every
greenfield run that is not on OpenCode. The question writes nothing and nothing waits on it, so it costs nothing to
ask it last, before the report.

That check names one of four install states, in the five shapes its output takes, and the question branches on which.
Read each quoted sentence as a clause inside the warning, never as its end: after every clause the warning names the
guards the check's own plugin copy leaves unrouted there, then closes with guidance to work only in a task worktree. The off state adds "and
never merge from it". The opted-in and unread states add that a merge from it waits on
`aidrian pr auto-merge --check --json`, which refuses on this host unless a guard of a registered setup judged a call
of that session lately.
Report the decision apart from the state: a decision nobody made is not a setting that is off, so neither line stands
for the other.

| What the step 4 check printed | State | The question | The report |
| --- | --- | --- | --- |
| The OpenCode warning, with the clause "This install asks for none of them." in it | off | ask it | `session guards: <answer>; install off` |
| The OpenCode warning, with the clause "This install asks for them, which no config file can show took effect." in it | opted in | skip it | `session guards: not asked; install opted in already` |
| The OpenCode warning, saying its config "could not be read, so whether this install asks for them is unknown" | unread, install named | ask it: unread is not off | `session guards: <answer>; install state unread, <the files it named>` |
| A `host.config:` warning that a config could not be read whole, and no OpenCode warning | unread, install unnamed | skip it: no entry can be located in a file the check could not read | `session guards: not asked; install state unread, <the file>`, then that warning's own fix, to read or remove the file and run the check again |
| Neither warning | no install named | skip it | `session guards: not asked; no OpenCode install named` |

`<answer>` is `left the entry unchanged` where the Human declined, `the Human adds the entry option` where they turned
it on, and `not asked` where nobody was there to answer. A decline says what the run did, never what the install is:
only the `install` clause beside it says that, and for an unread row it stays unread. Where that row came from a config
the check could not read, carry its own recovery line into the report, to read or remove the file it named and run the
check again, since until then what the entry asks for is not known. A run that stops at step 1, as in a guarded main checkout,
never reaches the step 4 check this question hangs off, whatever step 1's own check printed: that check does name the
install there, since the guard key lives in a config file the project already has, but step 2 is where the question no
longer is. Such a run asks nothing and the report names the choice unasked.
With nobody there to answer, such as a run handed every other answer up front, leave the entry unchanged and
report the question as not asked, with the state the check named beside it. It never blocks a setup, and no answer to it is ever assumed.
This question belongs to an onboarding run. A project that passes every readiness item goes straight to step 6, which
asks nothing at all; there the choice stays in `aidrian check`'s own warning and in the plugin repository's
`docs/config-recipes.md`, and the report says so rather than asking.

What the answer does not decide: the **child-Stop** checks of what a subagent reports run on every install here, the
default one included, because that route shares root Stop's callback and so refuses no tool call. Each can send the
subagent back: the evidence check, on a test claim with no run; the delivery check, which has two triggers and a
correction for each: for a file the subagent's own report names as written that is not there, it is told to write it
now, correct the path, or say it removed it on purpose; for a handoff its brief named and it did not write, the subagent
is sent back for that file. What the hook itself then does with it, and so who a dispatcher waits on, is not stated
here: it is in the plugin repository's `docs/providers/opencode.md`, under "Optional session guards", which is where
this host's own answer is recorded, for a default install and an opted-in one alike, and the section kept current when
it changes; the marker check, on a brief marker naming a path the hook cannot fill; and the background check, on a
background task of its own still running. So neither answer below turns any of them on or off, and neither may be
offered or declined as though it did.

Two choices, in this order:

1. **Keep the default** (recommended): the entry is left exactly as it is. Where the check named the install as off,
   that leaves an install registering no tool route, so no Bash rule, write rule, GitHub or tracker check, agent
   gate, or config guard runs on that host and the recipe's own switches are all that hold a session
   there, the child-Stop checks above excepted, which run either way. Where it could not read the entry, declining
   says only that nothing was changed: what that install registers is unread, and no line may call it off.
2. **Turn the session guards on** (`"sessionGuards": true` on the plugin entry). Whatever the project configures, a
   session there then gets the **config guard**, which stops a subagent writing `.aidrian/config.json` or this
   machine's switches, and with it the handoff, project-run, confine and attempt-clone guards; the **Bash rules**
   `merge-review`, `ready-hold` and `ready-checks`, which hold a merge and a ready mark; the **GitHub** checks that
   decide the same two on a direct call; the first rule of the **tracker** check, which whatever `tracker.enabled` says
   lets no session merge or mark a pull request ready through a tracker's own tool; and the **question guard**, which
   refuses a question to the Human that says "you" or "I" where it should name both sides, and any question that names
   this pull request, PR or branch, or the same one, while one of its option labels recommends yes, as
   "Yes (Recommended)" does, whatever it asks, dropping work from the change included. It adds nothing to what a
   subagent's report is checked for: the child-Stop checks above are already running.
   Three more wait on a key this project may not set, so name the key beside each rather than the check: the per-agent
   **agent gate** on `agents` in config.json or the local file; the **write rules**' refusal of an edit to a tracked
   file in the main checkout on `git.mainCheckout.guard: true`, which Q5 asks for in this same run; and the Bash rule
   `public-text`, which keeps a private word out of public GitHub text, on `github.publicText.patterns` or a word in
   the git-ignored `.banned-terms.local`. The rest of the tracker check, its judgement of a call against
   `tracker.writeTools`, waits on two things, not one: `tracker.enabled` exactly `true`, since the hook returns before
   that judgement for any other value, and the called tool being in `tracker.writeTools`. A tracker half configured, or
   set `"enabled": false`, carries the list and still gets none of it. Q1 answers both.
   What it costs: calls OpenCode makes through Code Mode, its own wrapper for MCP tools, are refused while the guards
   are on, so wrapped MCP tooling that works today stops working, and a server set `codemode: false` is judged like any
   other call. Every tool whose standard name the bridge cannot read is refused too, a **session move** among them,
   which is how this host's own guidance makes a task worktree the session's directory. A child's report can earn a
   correction before the parent gets its result, which costs an extra model turn. The checks are for attended work in a
   task worktree: they authorize no merge and no unattended work.

What the report adds to the line the table above gives:

- Left unchanged, not asked, or any state that skips the question: nothing about the entry, no edit and no command,
  since nothing is to be applied, and nothing beyond that line except the recovery line the table gives a row whose
  config could not be read.
- Turn them on: after the line, the entry and the restart below, for the Human to put on the plugin entry their own
  session loads, in place, keeping its package reference and every other option it carries. Name every place that entry
  can be, or an operator edits the wrong file: `opencode plugin add` writes to the global config, so that one first,
  at `OPENCODE_CONFIG_DIR`, else `XDG_CONFIG_HOME/opencode`, else `~/.config/opencode`; then the file `OPENCODE_CONFIG`
  names, wherever it points; then `opencode.json` or `opencode.jsonc` in the project root and the folders above it,
  each with its `.opencode` folder beside it.
  Run no command to find which of them holds it: that is not what the step 4 check answers, and the check's answer and
  a session's own can differ. The check reads every file named above, the one `OPENCODE_CONFIG` names included even
  where it points into a folder below the project. What it does not read is a folder below the project root with a
  config of its own, which a session opened in that folder does load, so a nested entry can decide a session the check
  never saw. The walk a session makes is recorded in the plugin repository's `docs/providers/opencode.md`, under
  "Rules for the other hosts' sessions".
- Never add a second entry, anywhere, and say why rather than only saying not to: a duplicate is not refused. OpenCode
  loads one of the two without a word, while `plugin check` and `plugin update` fail on
  `Duplicate plugin ID: aidrian`, so an entry added with the option can be the copy that never loads, and a session
  can start normally while the guards are off and someone believes they are on. That page's "Install" section records
  the trial, on both platforms, including which copy the session loaded.

```jsonc
{ "package": "<the package reference the entry already names>", "options": { "sessionGuards": true } }
```

```sh
opencode service restart
```

Never report the guards as live: no config file shows a registration took effect.

## Applying it, in the step 3 brief

- Merge the recipe into `.aidrian/config.json`, key by key; a key the project already sets keeps its value,
  and the proposal names each kept key. Leave out `git.mainCheckout`: Q5 writes the guard, last.
- `github.requiredChecks`: put the names of the CI checks the project's workflows run on a pull request in place of `"test"`.
  Each name is a part of a check's name, so one entry covers every row of a matrix it names. Name an always-run
  aggregate gate with a leading `=`, the whole name, such as `=🎭 E2E` beside the shards `🎭 E2E Shard 1/6` … `6/6`:
  as a part it would require each shard too, which no `conditionalChecks` entry can then let skip (docs/config.md
  § Naming a check).
  With none found, leave the key out, and the report says auto-merge stays off until it names one. Where the project's
  CI runs off the forge, such as a pre-push hook, the key stays out beside `github.checks` `"none"`, and the report says
  auto-merge stays off and the Human merges until the project adds checks on the forge, names them here, and sets
  `github.checks` to `"expected"` or leaves it out (docs/config.md § No forge checks).
- `github.conditionalChecks`: put the checks a path filter may turn off in place of the angle-bracket placeholder,
  such as a job that runs only on a change to its own paths. With none, leave the placeholder as it is: no check may
  skip then, since no check name can contain it, and one that skips fails the pull request as an unexpected skip.
  Never replace it with the empty list, which lets any check the required entries do not name skip and still read
  ready. Leave the key out only where `github.requiredChecks` is left out too, and say so in the report either way.
- `full-autonomy`, `full-autonomy-solo`, and `autopilot`: put the project's web screens in place of the placeholder target in `review.visual.targets`,
  one target per group of screens, each with its files' globs and the routes that show them. Where the file path says the
  route, give `routeFrom` (a `re:` pattern and a route template) in place of listed routes, so a new screen needs no
  config change, and set `requires.aidrian` to the running plugin's version. `review.visual.platform`
  takes only `"web"`: with no web screen, such as a native-only app, leave out `review.visual` and still set
  `review.productFeedback` with `files`, and the report says no capture covers its screens. Set
  `review.productFeedback.files` to the project's UI file patterns: every screen component, the hooks and helpers beside
  them, the locales, and the styles. Unset, it falls back to the targets' files, and a pull request whose every changed file is outside them, on the
  default branch and the base alike, can pass with no feedback. With no screen yet, leave out
  `review.visual` and `review.productFeedback`. The report says the screen check is off, and that with the first UI of
  any kind, native included, the team turns on `review.productFeedback.auto` with `files`, and adds `review.visual`
  only for web screens. `aidrian check` warns only about a tracked web screen, so a native screen gets no reminder.
- Set `requires.aidrian` to the running plugin's version when the recipe sets any `github.autoMerge`,
  `unattendedWaiver`, `review.unattendedSignoff`, `session.handoff.continue`, `solo`, or `projectRun` key.
- `full-autonomy-solo`: the report says the Human merges the change that adds `solo`, since auto-merge never merges a
  policy file, and names what a project run still needs, which `aidrian project preflight` checks: `github.reviewer`,
  `tracker.provider`, `projectRun.unverifiedHosts`, which the team sets only after reading its risk, and, on Claude
  Code, `"autoContinueAtUsageLimit": true` in the user's own settings, since a usage limit stops the run's driver too.
  The proposal never adds `projectRun.registries`, `unverifiedHosts`, `outsideSandbox`, `mcpServers`, or `localBinding`.
- On OpenCode, no recipe touches the session guards, since they live on the plugin entry and not in
  `.aidrian/config.json`. Every recipe leaves the default install, which registers no tool route: no Bash
  rule, write rule, GitHub or tracker check, agent gate, or config guard runs there, so the recipe's
  own switches are all that hold a session. Root and child Stop run either way, so a subagent's report is still checked
  and the `Handoff file:` a brief named is still written. `"sessionGuards": true` on the entry is for attended work in a task
  worktree, refuses unknown tools, judges each tool call inside Code Mode as a direct one, and authorizes no merge and no
  unattended work. This brief names no answer to the session-guard question: it is asked at the end of step 4, after
  this dispatch has returned, and the session's own step 5 report names it.
- Never write `.aidrian.local.json`: the config guard refuses any subagent's write of it. Return the recipe's
  machine switches below, for the Human to add in the main checkout. The report prints them.

## Machine switches

Switches only `.aidrian.local.json` holds, so a pull request alone never turns them on: `solo`, committed on the
default branch, turns the unset ones on, and only the Human merges the change that adds it. It does not turn on
`github.autoMerge`, and nor does `github.autoMerge.default`: every recipe that merges with no one asking names that
switch below, so write it even under `solo`, or a project run stops at its preflight.

- `full-autonomy`: `{ "github": { "autoMerge": { "enabled": true }, "unattendedWaiver": { "enabled": true } }, "unattendedSignoff": "on", "handoff": { "background": "on" } }`
- `autopilot`: `{ "github": { "autoMerge": { "enabled": true } }, "handoff": { "background": "on" } }`
- `hands-on`: none.
- `full-autonomy-solo`: `{ "github": { "autoMerge": { "enabled": true } } }`
