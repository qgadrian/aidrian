# Config recipes

Four starting configs for a project, from the most autonomous to the most hands-on, written for a developer working
alone. Pick the one closest to how the Human works, copy it, and change what the project needs. Each is checked by `test/config-recipes.test.mjs`:
`aidrian check` passes on it, and this page shows each file in [`plugins/aidrian/recipes/`](../plugins/aidrian/recipes) exactly.
The `harness-setup` skill offers them as its working-style question.

| Recipe | The Human | Sessions stop for |
| --- | --- | --- |
| [Full autonomy, solo](#full-autonomy-solo) | Runs the project alone, and is not there for a whole tracker project | The same as full autonomy |
| [Full autonomy](#full-autonomy) | Is not there | Security verdicts, critical-flow sign-offs, and hard product calls in a floor class |
| [Autopilot](#autopilot) | Supervises several sessions from above | Product calls, extra review rounds, the floor classes |
| [Hands-on](#hands-on) | Works beside each session | Every decision, the ready mark, the review loop, the handoff |

How to apply one:

1. Merge the recipe into `.aidrian/config.json` and commit it on the default branch.
   Its switches, such as `autoMerge.allow`, are read from the base branch, never from the working copy,
   so they count only once merged.
2. Add the machine switches the recipe names, if any, to `.aidrian.local.json` in the main checkout.
   A few switches live only there, so a pull request alone never turns them on: [`solo`](config.md#solo), committed on
   the default branch, turns the unset ones on, and only the Human merges the change that adds it. A subagent may not
   write them.
   No recipe sets one in `config.json`, and none opens a project run's sandbox further: a team adds
   `projectRun.registries`, `unverifiedHosts`, `outsideSandbox`, `mcpServers`, or `localBinding` itself, after reading its risk.
3. Replace `"test"` in `github.requiredChecks` with the names of the project's CI checks. Auto-merge stays off without one.
   A project whose CI runs off the forge, such as a pre-push hook, sets `github.checks` to `"none"` and leaves the key
   out instead; auto-merge stays off there too, and the Human merges ([No forge checks](config.md#no-forge-checks)).
   In a recipe that merges alone, replace the placeholder in `github.conditionalChecks` with the checks a path filter
   may turn off, and the placeholder screen target too, `src/app/**` at `/`, with the project's
   web screen files and routes. With no web screen, leave out `review.visual`, and with no screen at all, both keys:
   [Screens checked on every device](#screens-checked-on-every-device).
   A recipe cannot know which of a project's checks may skip, so it names an angle-bracket placeholder no check name
   can contain rather than the empty list: until it is replaced, no check may skip, and one that does fails the pull
   request with `unexpected skip`, which names itself at setup time. The empty list is the permissive default, and in a
   recipe that merges with nobody watching it would let a check the required entries do not name skip and still read
   ready. With no check that ever skips, leave the placeholder as it is, and keep the angle brackets: they are what
   makes a match impossible ([`github.conditionalChecks`](config.md#keys)).
4. Set [`requires.aidrian`](config.md#plugin-version) to the plugin release the project runs, since an older plugin
   rejects keys it does not know.

A recipe sets only the keys it changes; [config.md](config.md#keys) holds every key and its default.
The ones that merge alone, full autonomy, its solo form, and autopilot, also turn on a screen check: `review.visual`
captures for the visual reviewers and `review.productFeedback` before the ready mark, around a placeholder target
that setup replaces, as it replaces `"test"` and the `github.conditionalChecks` placeholder.
What each part needs to run, and what it does without it, is in the section below.
Hands-on leaves that check out, since the Human tries the screens, and can add it:
[Screens checked on every device](#screens-checked-on-every-device).
It sets nothing about the host's own permissions: how often Claude Code or Codex asks before a tool runs is the host's
setting, and the more autonomous recipes pay off only with a permission mode that does not stop each command.
Nor does any recipe set a host's own guards: on OpenCode those are an option on the plugin entry, chosen at the install
line, and each recipe below says which install state it leaves ([Session guards on OpenCode](#session-guards-on-opencode)).
They also need the host to let a session push to the repository's remote, which the
[push preflight](handoff.md#the-push-preflight) checks before a run no Human attends starts work.

## Full autonomy, solo

One person owns the project and runs whole tracker projects with no one watching, with the `project-autopilot`
skill: one attended first turn, then a session per issue. It is the [full autonomy](#full-autonomy) recipe, with two
keys more.

`.aidrian/config.json`:

```json
{
  "version": 1,
  "solo": true,
  "github": {
    "requiredChecks": ["test"],
    "conditionalChecks": ["<the checks a path filter may turn off>"],
    "markReady": "auto",
    "reviewLoop": "auto",
    "extraRounds": "auto",
    "autoMerge": { "allow": true, "default": "on", "strategy": "squash", "deleteBranch": true, "deleteWorktree": true },
    "unattendedWaiver": { "allow": true }
  },
  "review": {
    "unattendedSignoff": { "allow": true },
    "visual": { "platform": "web", "targets": [{ "files": ["src/app/**"], "routes": ["/"] }], "viewports": [390, 1024, 1440] },
    "productFeedback": { "auto": true, "decidedBy": "product-manager" }
  },
  "decisions": {
    "mode": "decide-reversible",
    "maxMode": "decide-reversible",
    "unattended": { "safeDefaults": "all" }
  },
  "quorum": { "product": { "autoStart": true, "approval": "review-later" } },
  "session": { "handoff": { "mode": "auto", "continue": "background", "maxChain": 5 } },
  "audits": { "triage": { "issueCreation": "auto" } },
  "projectRun": { "allow": true }
}
```

Machine switch, in `.aidrian.local.json`:

```json
{ "github": { "autoMerge": { "enabled": true } } }
```

[`solo`](config.md#solo) turns on each of the three that full autonomy names, the unattended waiver,
`unattendedSignoff`, and `handoff.background`, on every machine whose local file leaves it unset, so only auto-merge's
switch is left to write: a merge no Human attends rests on this machine's own word, and no committed key, `solo` and
`github.autoMerge.default` included, supplies it ([Merge trust](review.md#merge-trust)).
A local `"off"`, or a local file that git tracks or that the plugin cannot read, still wins on that machine. An error
the local file's own check finds turns those three off; an error only `aidrian check` finds leaves every switch as
written ([Auto-merge](config.md#auto-merge) gives the places).

The recipe leaves out [`autonomy.full.allow`](config.md#full-autonomy), the opt-in that lets a recorded check stand in
for the Human at a floor; a team adds the key when it wants that. Without it, a domain whose unreviewed decisions reach
`decisions.unreviewed.pauseDomainAt`, 10 of them or one 7 days old by default, goes back to asking, so a long run with
nobody to review them stops deciding. [Full autonomy sets that pause aside](config.md#the-decisions-pause).
With it committed, `solo` turns on its machine switch too, as it does the three above.

What it adds to full autonomy:

- `solo` is read from the default branch on GitHub, and its local ref must say it too, so a working copy or a pull
  request alone turns nothing on. A pull request that adds it changes a policy file, which auto-merge never lets
  through: the Human merges it. Whoever can push to the default branch turns the switches on for every machine that
  sets none, so protect it with no bypass.
- [`projectRun.allow`](config.md#project-run) lets the `project-autopilot` skill start a run. Its other keys keep
  their defaults: one issue at a time, at most 300 sessions a run, and 6 hours an issue.
- **On OpenCode**, as in all four recipes, it leaves that host's default install, which registers no tool route:
  no Bash rule, write rule, GitHub or tracker check, agent gate, or config guard runs, so a run's own sessions
  write, merge, and report with nothing but this config and the two Stop routes holding them. `aidrian check` there reports "This install asks
  for none of them". A run with nobody watching needs a host whose guards are unconditional, and the opt-in is not
  that: it authorizes no unattended work ([Session guards on OpenCode](#session-guards-on-opencode)).

What a project run needs beyond this recipe; `aidrian project preflight`, in the run's first, attended turn, names each
one missing as a blocker, but the registries:

- `github.reviewer`, the review bot every unattended merge waits on, and `tracker.provider`.
- `projectRun.unverifiedHosts: true`, set after reading its risk: no live run has verified either host's project
  start yet ([Claude Code](providers/claude-code.md#project-start), [Codex](providers/codex.md#project-start)).
- `projectRun.registries` for the package registries the project installs from, when its sessions install
  dependencies; this recipe lists none, since each one widens the hosts the sandbox reaches, and most give a channel
  out of it ([Project run](config.md#project-run)).
- On Claude Code, `"autoContinueAtUsageLimit": true` in the user's own settings, since a usage limit stops the driver too.
- On Claude Code, the runs folder trusted once: `mkdir -p <state>/runs` when it does not exist yet, then run `claude`
  there and accept its trust question, since a start in a folder the host has not trusted starts nothing. `aidrian project preflight` names it as `blocker trust`.

How a run relates to the handoff chain, and what stops it for a person, are in [Handoff](handoff.md#a-project-run).

## Full autonomy

No one is watching. A session takes a task to a merged pull request and continues itself in a new session when its
context grows, and the Human reads the results afterwards: the merged pull requests, the decisions queued in their
bodies, and the lesson inbox.

`.aidrian/config.json`:

```json
{
  "version": 1,
  "github": {
    "requiredChecks": ["test"],
    "conditionalChecks": ["<the checks a path filter may turn off>"],
    "markReady": "auto",
    "reviewLoop": "auto",
    "extraRounds": "auto",
    "autoMerge": { "allow": true, "default": "on", "strategy": "squash", "deleteBranch": true, "deleteWorktree": true },
    "unattendedWaiver": { "allow": true }
  },
  "review": {
    "unattendedSignoff": { "allow": true },
    "visual": { "platform": "web", "targets": [{ "files": ["src/app/**"], "routes": ["/"] }], "viewports": [390, 1024, 1440] },
    "productFeedback": { "auto": true, "decidedBy": "product-manager" }
  },
  "decisions": {
    "mode": "decide-reversible",
    "maxMode": "decide-reversible",
    "unattended": { "safeDefaults": "all" }
  },
  "quorum": { "product": { "autoStart": true, "approval": "review-later" } },
  "session": { "handoff": { "mode": "auto", "continue": "background", "maxChain": 5 } },
  "audits": { "triage": { "issueCreation": "auto" } }
}
```

Machine switches, in `.aidrian.local.json`:

```json
{ "github": { "autoMerge": { "enabled": true }, "unattendedWaiver": { "enabled": true } }, "unattendedSignoff": "on", "handoff": { "background": "on" } }
```

What it turns on:

- Pull requests are marked ready and merged with no one asking, once `aidrian pr checks` and the review pass
  ([Auto-merge](config.md#auto-merge)). `default: "on"` opts a machine in only for an attended merge, so a merge
  with no one asking needs this machine's own `github.autoMerge` switch above, and deleting the local file withdraws it
  ([Merge trust](review.md#merge-trust)).
- At the review round cap, a judge grants one more round (`extraRounds: "auto"`), and a judge's recorded verdict can
  stand in for the Human's answer to the merge guard ([Unattended waiver](config.md#unattended-waiver)) and close a
  disputed invariant ([unattended rulings](review.md#unattended-rulings)).
- Agents settle every reversible decision ([Decisions](config.md#decisions)), and an unattended run takes a safe default
  even on a floor class (`safeDefaults: "all"`). A hard product call runs a quorum, and work goes on on its ruling,
  unless the call is in a floor class, such as money or data loss: then the ruling waits for a person, and the work that
  depends on it is parked.
- On Claude Code, the handoff continues in a background session with nothing typed, up to 5 in a row ([Handoff](handoff.md)).
  Codex has no background route: there the handoff writes a brief, and a person resumes it.
- Persona-audit triage files issues without asking.
- The screen check: while product feedback is on, as the recipe turns it on, a pull request whose changes match the
  feedback list in force owes product feedback before the ready mark, with a persona walk when the project has a persona.
  That list is the union of the default branch's and the base's: each gives its `review.productFeedback.files`, or
  its targets' files when it sets no `files` list. A change to a screen a target names is captured at a phone, a
  tablet, and a desktop width only when the review runs a visual reviewer and the capture can reach the app; the
  recipe adds no flow that requires one, so add the review doc's flow to put one in the plan
  ([Screens checked on every device](#screens-checked-on-every-device)).
- `decidedBy: "product-manager"` lets a `product-manager` agent's recorded verdict settle the feedback's product choices,
  any decision on a minor item, and a `defer` with a reason on a defect, so a pull request can reach the ready mark and
  the merge with a deferred defect and no person in it ([Who decides](config.md#who-decides)). Without it, a draft with
  one open choice waits for the Human. An answer the Human already gave it never replaces, with it on or off.
- **On OpenCode** almost none of this reaches the host's own checks: the recipe leaves the default install, which
  registers no tool route, so `merge-review`, `ready-hold`, `ready-checks` and `public-text` hold nothing there, and no
  agent gate or config guard runs either. The child-Stop checks of a subagent's report do run, there as anywhere. `aidrian pr auto-merge` refuses such an install at
  [the host row](providers/opencode.md#the-merge-gates-host-row), since nothing there would have judged the merge call,
  and the opt-in is that row's precondition and no licence ([Session guards on OpenCode](#session-guards-on-opencode)).

What it still keeps for a person: a security verdict and a critical-flow sign-off, which no setting hands to an agent;
a hard product call in a floor class, after its quorum; on Codex, resuming a handoff;
a pull request that edits what steers the harness, such as `AGENTS.md`, a skill, or `.claude/`, unless the project also sets
`github.autoMerge.includeGuardedPaths` after reading its risk; and a merge that branch protection forbids.

## Autopilot

The Human runs several sessions at once and looks in now and then. Sessions do the routine work alone and stop at a
few points that keep them from drifting: a product call and a review that needs a round past the cap.

`.aidrian/config.json`:

```json
{
  "version": 1,
  "github": {
    "requiredChecks": ["test"],
    "conditionalChecks": ["<the checks a path filter may turn off>"],
    "markReady": "auto",
    "reviewLoop": "auto",
    "extraRounds": "ask",
    "autoMerge": { "allow": true, "default": "on", "strategy": "squash", "deleteBranch": true, "deleteWorktree": true }
  },
  "review": {
    "visual": { "platform": "web", "targets": [{ "files": ["src/app/**"], "routes": ["/"] }], "viewports": [390, 1024, 1440] },
    "productFeedback": { "auto": true }
  },
  "decisions": {
    "mode": "decide-reversible",
    "maxMode": "decide-reversible",
    "domains": { "product": "ask" }
  },
  "quorum": { "product": { "autoStart": true, "approval": "first" } },
  "session": { "handoff": { "mode": "auto", "continue": "background", "maxChain": 3 } }
}
```

Machine switches, in `.aidrian.local.json`:

```json
{ "github": { "autoMerge": { "enabled": true } }, "handoff": { "background": "on" } }
```

What it turns on, and where it stops:

- Ready marks, the review loop, and the merge run alone, once `aidrian pr checks` and the review pass.
- Agents settle reversible UX, architecture, and backlog decisions. Product decisions ask (`domains.product: "ask"`),
  and a hard product call first runs a quorum, so the question the Human gets comes with a recommendation.
- An extra review round past the cap needs the Human's yes (`extraRounds: "ask"`), and so does a waiver: it is left off.
- An unattended run parks a floor-class decision for the Human instead of taking a default.
- On Claude Code, the handoff continues in the background, up to 3 in a row before a person looks.
  On Codex it writes a brief for a person to resume.
- The same screen check as full autonomy, with the same needs: while feedback is on, a pull request whose changes
  match the list in force on the default branch and the base owes product feedback.
- **On OpenCode** the recipe leaves the same default install as the others, with no tool route registered, so the
  merge and the ready mark it runs alone are held by no Bash rule or GitHub check there, and no agent gate reads a
  subagent's call; the child-Stop checks of what it reports run either way. [The host row](providers/opencode.md#the-merge-gates-host-row) refuses the
  merge for that reason ([Session guards on OpenCode](#session-guards-on-opencode)).

## Hands-on

The Human works beside each session and wants the harness's checks without its autonomy. This is the most
interrupting recipe: sessions ask before each decision, before the review loop, before marking a pull request ready,
and before a handoff.

`.aidrian/config.json`:

```json
{
  "version": 1,
  "git": { "mainCheckout": { "guard": true } },
  "github": {
    "markReady": "ask",
    "reviewLoop": "ask",
    "extraRounds": "ask",
    "reviewGate": { "enabled": true, "checklist": null }
  },
  "decisions": { "mode": "ask", "maxMode": "ask", "secondLook": { "agent": "critic", "minSeverity": "medium" } },
  "session": { "handoff": { "mode": "ask", "continue": "none" } },
  "audits": { "triage": { "issueCreation": "confirm" } }
}
```

No machine switch.

What it turns on:

- The [main-checkout guard](hooks.md#main-checkout): work happens in task worktrees, never in the folder the Human uses.
- The [review gate](config.md#review-gate): the review bot is asked only once a local review of the diff is on record.
- Every decision goes to the Human, and the second look starts at `medium` severity instead of `high`.
- The review loop is offered, not started, and the author marks a pull request ready. Nothing merges unasked.
- The session-length reminder asks before a handoff, and the handoff writes a brief only.
- Persona-audit triage confirms each issue before creating it.
- **On OpenCode** the main-checkout guard above waits on that host's own opt-in: the recipe leaves the default install,
  which registers no tool route, so no write rule refuses an edit of a tracked file, no Bash rule refuses a commit
  there, and no agent gate or config guard holds a subagent, until the plugin entry carries `"sessionGuards": true`.
  This recipe's attended work in a task worktree is what that option is for
  ([Session guards on OpenCode](#session-guards-on-opencode)).

## Session guards on OpenCode

No recipe here touches OpenCode's own config, so each of the four leaves that host's default install, which refuses no
tool call at all: root Stop, the child Stop that checks and delivers what a subagent reports, and the hooks that only
observe a call run, and the plugin entry's `options.sessionGuards` is what admits the rest, since without it the install
drops the `PreToolUse` event whole (`eventsFor` in `plugins/aidrian/opencode/routes.mjs`). The two Stop routes share one
`experimental.idle` callback and no tool call passes through it, which is why they are in the default registry and the
six tool routes are not.
The choice is at the install line and not in `.aidrian/config.json`
([optional session guards](providers/opencode.md#optional-session-guards)).
The `harness-setup` skill offers it as a question of its own, on every onboarding run whose `aidrian check` finds an
OpenCode install that has not already opted in, so a project meets the choice while it is being set up rather than in a
warning afterwards. It asks that question last, from the check it runs after writing the project folder, because only
that run reads OpenCode's config files, and it reads them whichever host the session is on. An install state the check
could not read is asked about rather than skipped. A project already set up asks nothing, there or anywhere: the
warning and this page are where its choice stands. The default is unchanged either way: declining writes nothing, and a
run with nobody there to answer keeps the default and reports the question as unasked.

What a default install there does not run, on any recipe below:

- Every **Bash rule**, among them `public-text`, the one that keeps a private word out of public GitHub text, and
  `merge-review`, `ready-hold` and `ready-checks`, which hold a merge and a ready mark.
- The **write rules**, the refusal of an edit to a tracked file in the main checkout among them.
- The **GitHub** and **tracker** checks of a direct call.
- The **question guard**, which refuses a question to the Human that says "you" or "I" where it should name both sides,
  and any question that names this pull request, PR or branch, or the same one, while one of its option labels
  recommends yes, as "Yes (Recommended)" does, whatever it asks, so a question about dropping work from the change is
  refused too.
- The whole **agent gate** hook: the per-agent tool gates, the config guard that stops a subagent writing
  `.aidrian/config.json` or this machine's switches, and the handoff, project-run, confine and attempt-clone guards.

What it does run, on every recipe: root Stop, and the child-Stop checks of what a subagent reports — the delivery check,
which writes the `Handoff file:` a brief named when the agent itself did not, the marker, background and evidence
checks, and the `stop` row behind the dispatch record.

So on a **default** install there a recipe's own switches are all that hold a session, and the three recipes that merge
alone are refused at [the host row](providers/opencode.md#the-merge-gates-host-row) for exactly that reason. Both halves
of that sentence turn on the install, not on the host: where the entry carries `"sessionGuards": true` and the setup
registered its hooks, the host row is answerable
([configured merge](providers/opencode.md#the-merge-gates-host-row)), and the config guard runs on every tool call,
refusing a subagent, and a main session it classifies as unattended, the write of `github.autoMerge` and this machine's
other switches. That classification is the unattended mark whatever **started** the session filed, or the
started-unattended state when no mark exists yet, so walking away from an interactive session with no mark does not
produce it: what stays writable there is the own write of a main session the guard classifies as attended, as on any
host.

`false` is still the default there, and it is the compliant choice rather than a gap left open. With the checks on,
every tool the bridge cannot read by a standard name is refused (`plugins/aidrian/opencode/bridge.mjs`), OpenCode's own
`automation_*` and `generate_image` tools among them, and every built-in `opencode_*` tool but the two MCP resource tools,
which have standard names: its session and worktree tools by name, a session move as `move`, the rest as unidentified.
So an install that gained the checks on an upgrade
nobody asked for would lose tools that worked. Native and MCP tools keep working and are guarded, in Code Mode as much
as directly: the outer `execute` wrapper runs no route and each tool call its program makes is judged like any other
call, while what a program does without a tool call, such as `fetch()`, reaches no hook, and the wrapper is refused
while OpenCode's `codemode_agents` or `full_codemode` flag is on,
which the opt-in's own section gives
([optional session guards](providers/opencode.md#optional-session-guards), [its limits](providers/opencode.md#limits)).
The checks are scoped to attended work in a task worktree: they authorize neither merging nor unattended work.

`aidrian check` tells three install states apart, reading OpenCode's config files alone, so each says what the install
asks for and never that a callback is live:

- **The default**, which every recipe here leaves, and where a declined or unasked setup question leaves it too:
  no entry asks for the option, and the warning adds "This install asks for none of them."
- **Opted in**: an entry carries `"sessionGuards": true`, and the warning adds "This install asks for them, which no
  config file can show took effect."
- **Opted in, with nothing registered**: read as the opt-in it is written as, since no config file shows a registration
  took effect. That path is named uncovered rather than claimed about, so neither a recipe nor a check may call the
  checks live.

After that clause the warning names each guard the route registry of the plugin copy running the check leaves
unrouted on that install, since OpenCode may load another revision: on the default, every tool guard and the question,
agent-dispatch and worktree-entry checks; on the opt-in, only the agent-dispatch and worktree-entry checks. A hooks file
it cannot read is named as such. It also names the paths no install covers.

Every state ends with "Work there only in a task worktree", and how it goes on depends on the state. The default ends
"and never merge from it", as it always did. The opt-in, and an install whose answer could not be read, end "and merge
from it only when `aidrian pr auto-merge --check --json` permits that pull request, which it refuses on this host
unless a guard of a registered setup judged a call of that session lately". Neither says a guard runs or a merge is
permitted.

## Screens checked on every device

Full autonomy and autopilot merge with no person looking, so they turn on two checks of a screen change:

- `review.visual` captures each route a change touches at 390, 1024, and 1440 px, a phone, a tablet, and a desktop,
  for the visual reviewers to check. A route is touched when a changed file matches its target's `files`, and the
  capture runs only when the review's plan holds a visual reviewer, `designer` or `ux-specialist` by default.
  The recipes add no flow that requires one, so a review whose plan leaves both out captures nothing. The
  `staff-screens` flow of [the review doc's config](review.md#screens-checked-on-every-device), which requires
  `agent:designer` and `agent:ux-specialist`, puts them in the plan of each change that triggers it.
- `review.productFeedback.auto` makes a user-facing pull request owe product feedback before it is marked ready: the
  `product-manager` agent's read, and a persona's walk of the change in the running app when the project has a usable
  persona. The feedback is no approval and no merge block; only the ready mark waits for it. A product choice in it
  stays the Human's, so an unattended run leaves that draft, unless `review.productFeedback.decidedBy` is
  `"product-manager"`, as full autonomy sets it: a `product-manager` agent's verdict then settles it ([Who decides](config.md#who-decides)).

A change that matches only `review.productFeedback.files`, and no target, gets feedback but no capture.
Product feedback reads its list from the default branch and the base, never from the pull request: each branch gives
its `files`, or its targets' files when it sets no `files` list, and the list in force is the union of the two.
So a path a pull request adds to `files` does not count for that pull request, though its changes to files the list
in force already covers still owe feedback. A later pull request owes it while feedback is on and its changes match
the list then in force, as [`status`](config.md#the-commands) reads it.

The target, `{ "files": ["src/app/**"], "routes": ["/"] }`, is a placeholder, as `"test"` is: replace it with the
project's screen files and the routes that show them, one target per group of screens. The `harness-setup` skill does
this when it applies the recipe. [Screens checked on every device](review.md#screens-checked-on-every-device) has a
fuller config, with a flow whose invariants block the review, and what each key does.

Where a screen's file path says its route, the target can derive the routes, so a new screen needs no edit to this policy file:

```json
{ "files": ["src/screens/**"], "routeFrom": { "pattern": "re:^src/screens/(?:(.*)/)?view\\.\\w+$", "route": "/$1" } }
```

Each changed file of the target that the pattern matches is then captured at the route the template gives, alongside any listed `routes`.
That matters most where merges run alone: auto-merge refuses a policy file by default, so a pull request that lists its route there waits.
[Visual review](review.md#visual-review) has the rules, and what a file name that yields no path on the app does.
An older plugin rejects `routeFrom`, so [`requires.aidrian`](config.md#plugin-version) moves with it.

`platform` takes only `"web"` today: the capture opens routes in Playwright, and no adapter captures a native app.

Set `review.productFeedback.files` too, to the project's whole UI surface: every screen component, the hooks and
helpers beside them, the locales, and the styles. Unset, product feedback falls back to the visual targets' files,
which name only the routes worth capturing. A pull request whose every changed file is outside the lists of both the
default branch and the base can then read as `not_user_facing`, unless one of these cases counts it as user-facing. A
view with a rename or fewer files than it changed is matched against GitHub's whole comparison, where a rename counts
by both its paths; a list no comparison can make whole, or a file with no change type in a view kept as it is, counts
as user-facing ([`status`](config.md#the-commands)).
In one real project the fallback left out about 800 UI files, whole sections, every locale file, and the UI hooks
among them: a pull request that changed only those read as `not_user_facing`, and the ready hold let it through with
no feedback.
The recipes leave `files` out on purpose, since a placeholder there would hide the same gap.

What each part needs, and what happens without it:

- **Images**: Playwright in the project's dependencies and a base URL, `review.visual.baseUrl` in `.aidrian.local.json`
  or a `preview` command. Without either, the visual reviewers get a status instead of images and review from the code;
  the review goes on.
- **The persona walk**: a usable persona doc for the people who use the screens ([Personas](personas.md)). Without
  one, only the `product-manager` read runs.

A project with no screens yet leaves out `review.visual` and `review.productFeedback`: `review.visual.targets` may not
be empty, and a target that matches no file checks nothing. With its first UI of any kind, native included, the team
turns on `review.productFeedback.auto` with `files` for that UI, and adds `review.visual` only for web screens.
Do not wait for a warning: while auto-merge is allowed, `aidrian check` warns once git tracks a web screen file and
`review.visual` is still unset, but a native screen never triggers it, and the warning says nothing of product feedback.
[Auto-merge](config.md#auto-merge) says what counts as a screen file: web screen extensions only, so a `.tsx` or `.jsx`
file whose nearest `package.json` depends on `react-native` and not on `react-dom` does not count.

A project whose screens are all native, such as an iOS, Android, or React Native app, leaves out `review.visual`, since
no capture reaches its screens, and still sets `review.productFeedback` with `auto` and `files` for its UI, so its
changes to those files still owe product feedback before the ready mark.

Hands-on leaves the check out, since the Human is there to try the screens. A hands-on project that wants the captures
too adds the same two keys, or the fuller config of the review doc.

How a flow on the screens, as in the review doc's config, sits with each recipe:

- **Full autonomy**: leave `signoff` on the flow unset. The flow's reviewers close its invariants from the captures,
  and a disputed one goes to an [unattended ruling](review.md#unattended-rulings). `"signoff": "human"` makes every
  pull request that touches the screens wait for a person, which this recipe exists to avoid. Its
  `quorum.product.autoStart` is already on.
- **Autopilot**: the same, with `"signoff": "human"` only on the one or two flows a person must try before a merge.
  Its `quorum.product.autoStart` is already on.
- **Hands-on**: `"signoff": "human"` fits, since the Human is there to try the screens. Leave
  `quorum.product.autoStart` off: every product decision already goes to the Human, and the quorum would add dispatches
  before each question.

The persona walk runs at the persona's own device width, unless [`review.productFeedback.allWidths`](config.md#walking-every-width)
lists a changed file; the captures cover the other widths.
