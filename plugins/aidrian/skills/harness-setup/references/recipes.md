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
Read each quoted sentence as a clause inside the warning, never as its end: the warning puts the same closing
guidance after every clause, to work only in a task worktree and never merge from it.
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

Two choices, in this order:

1. **Keep the default** (recommended): the entry is left exactly as it is. Where the check named the install as off,
   that leaves an install registering no blocking route, so no Bash rule, write rule, GitHub or tracker check, agent
   gate, config guard, or child-Stop check runs on that host and the recipe's own switches are all that hold a session
   there. Where it could not read the entry, declining says only that nothing was changed: what that install registers
   is unread, and no line may call it off.
2. **Turn the session guards on** (`"sessionGuards": true` on the plugin entry). Whatever the project configures, a
   session there then gets the **config guard**, which stops a subagent writing `.aidrian/config.json` or this
   machine's switches, and with it the handoff, project-run, confine and attempt-clone guards; the **Bash rules**
   `merge-review`, `ready-hold` and `ready-checks`, which hold a merge and a ready mark; the **GitHub** checks that
   decide the same two on a direct call; the first rule of the **tracker** check, which whatever `tracker.enabled` says
   lets no session merge or mark a pull request ready through a tracker's own tool; and the **child-Stop** checks of
   what a subagent reports, each of which can send it back: the evidence check, on a test claim with no run; the
   delivery check, on a file reported as written that is not there and on a handoff the agent owes, which writes the
   `Handoff file:` brief it did not write itself, so until the option is on a handoff file exists only where the agent
   wrote one; the marker check, on a brief marker naming a path the hook cannot fill; and the background check, on a
   background task of its own still running.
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
- Turn them on: after the line, the file that holds the entry, the
  entry and the restart below. The entry may be in any config OpenCode reads, so the report never assumes one: name the
  file this command prints, and say the option goes on the entry there, in place, keeping its package reference and
  every other option it carries. A second entry of this plugin fails as `Duplicate plugin ID: aidrian`, and a
  project's own config carries the entry for that project alone, so adding one elsewhere would widen it.

```sh
plugin_root='<plugin root>'
node --input-type=module -e '
const [root, global] = process.argv.slice(1);
const { jsoncValue } = await import(new URL("lib/hosts/opencode-setup.mjs", `file://${root}/`));
const { readFileSync } = await import("node:fs");
const path = await import("node:path");
const folders = [global];
for (let at = process.cwd(); ; at = path.dirname(at)) {
  folders.push(at, path.join(at, ".opencode"));
  if (path.dirname(at) === at) break;
}
const files = [process.env.OPENCODE_CONFIG, ...folders.flatMap((f) => ["opencode.json", "opencode.jsonc"].map((n) => path.join(f, n)))];
for (const file of files) {
  if (!file) continue;
  let config;
  try { config = jsoncValue(readFileSync(file, "utf8")); } catch { continue; }
  const entries = [config?.plugin, config?.plugins].flatMap((l) => (Array.isArray(l) ? l : []));
  if (entries.some((e) => String(typeof e === "string" ? e : e?.package ?? "").includes("aidrian"))) console.log(file);
}' "$plugin_root" "${OPENCODE_CONFIG_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/opencode}"
```

  It reads the same configs the check reads, the file `OPENCODE_CONFIG` names, the global config, and every folder from
  this one up with its `.opencode` folder, and it names a file only for a parsed entry of this plugin in `plugins` or
  `plugin`. A mention of the name in a comment or another setting is no entry, and names no file, so the entry it finds
  in a folder above is not hidden by a nearer config that merely mentions it. Print no edit for a file it did not name:
  where it prints none, say the Human finds the entry themselves, and that adding one anywhere else either duplicates
  the plugin or changes which projects the install covers.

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
  With none found, leave the key out, and the report says auto-merge stays off until it names one.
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
  `.aidrian/config.json`. Every recipe leaves the default install, which registers no blocking route: no Bash
  rule, write rule, GitHub or tracker check, agent gate, config guard, or child-Stop check runs there, so the recipe's
  own switches are all that hold a session. `"sessionGuards": true` on the entry is for attended work in a task
  worktree, refuses unknown tools including the outer Code Mode `execute` wrapper, and authorizes no merge and no
  unattended work. This brief names no answer to the session-guard question: it is asked at the end of step 4, after
  this dispatch has returned, and the session's own step 5 report names it.
- Never write `.aidrian.local.json`: the config guard refuses a subagent's write of its switches. Return the recipe's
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
