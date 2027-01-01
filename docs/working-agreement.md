# Working agreement

The rules every change to this repository keeps. Every agent and session here reads this page, so it stays short.
How to build, check, and release a change is in [contributing.md](contributing.md).

## Where to work

- Work in a task worktree, `aidrian worktree new <branch>`, never in the main checkout.
  Several sessions share that folder, so on Claude Code and Codex the [main-checkout guard](hooks.md#main-checkout)
  blocks edits there, branch switches away from `main`, `git add -A`, and every commit or move of the branch, such as
  a reset or rebase, and the [commit guard](hooks.md#commit-guard) refuses a commit there too.
- On OpenCode work only in a task worktree. That half is absolute and independent of the rest: it is where to work,
  not what may be merged, and the guards above are unchanged there.
  Merging is no longer refused for the host alone. `aidrian pr auto-merge` accepts a [guard receipt](hooks.md#the-guard-receipt)
  in place of the unconditional capability this host cannot declare, which asks for `sessionGuards: true`, a setup that
  registered, and a guard of that setup having judged a call of this session within ten minutes; every other row of the
  gate still decides, and no state but that one lets the row pass ([its limits](providers/opencode.md#limits)).
  Which of those a session reaches is the machine's install and not the host. An install that asks for no session
  guards writes no receipt at all, its start line forbids every merge, and the merge skills that host receives describe
  none. This repository's own install asks for the guards, and its setup registers them, which changes two of the
  three — the start line names the gate as the decider and the two merge skills arrive with their shared steps, while
  `autopilot` keeps a body that stops at the draft
  ([configured merge](providers/opencode.md#the-merge-gates-host-row)) — and the gate is what decides, row by row.
  Its OpenCode sessions merged #1478, #1488 and #1490 through `pr-auto-merge` on the gate's exit 0 on 2026-12-31.
  No session turns the option on or off: an entry gains or loses it only when a person edits it.
  A receipt is evidence of one judged call, never a clearance.
- A session runs the plugin version installed on its machine, never the branch it edits.
  To see a change to a hook, skill, or agent at work, [try the branch](contributing.md#trying-a-branch).

## Rules for every change

- A standalone report ends the task. A nested ruling, background completion or merge confirmation settles only
  that question, job or pull request. The same applies at ready or manual handoff. If all remaining criteria
  are blocked, name the blocker for each. Report progress, check remaining scope and continue independent authorized
  work in the same turn. None grants new permission. Stop when the assignment is complete, paused, cancelled
  or blocked, including when all remaining work needs approval.
- Never end a turn naming an action that is not dispatched. Before ending one, read the message back for an action in
  future tense — "sending it for review next", "HAL9K will report when the shards land" — and either its call goes in
  the same turn, or it is already running and the sentence says so rather than naming it as what comes next, or the
  sentence comes out. The turn that relays several background results is where a named dispatch
  slides past, because relaying them reads as the deliverable; and "tell the user what you launched and end the
  response" covers the turn that launched something, never the turn that only named it.
  The [announce check](hooks.md#announced-work) catches the phrasings it can, on every host; the sentence is the rule.
- When a decision drops an approach, reconcile owned drafts, dependent work and the parent issue before continuing.
  A pause or recommendation alone leaves drafts open. Keep the branch, evidence and unmet criteria intact.
- Edit agents in `agents-src/`, `providers/`, or `agent-addons/`, then `npm run build`.
  Never edit `plugins/aidrian/agents/` or `plugins/aidrian/codex/agents/` by hand.
- `plugins/aidrian/lib/` and its scripts use Node 22 built-ins only: they run from the installed plugin, with no `npm ci`.
  Two of the three hosts install the plugin as a Git checkout with no `node_modules`, so a `dependencies` entry resolves
  on OpenCode alone and throws on the others. A package the plugin cannot do without is therefore **carried** in
  `lib/vendor/`, written and checked byte for byte against the pinned version by `scripts/vendor-yaml.mjs`, with its
  licence beside it and its attribution in `NOTICE`. One is carried today: the `yaml` parser that reads a project
  agent's frontmatter ([adr/0001](adr/0001-carry-the-pinned-yaml-parser.md)).
  Carry nothing else without the same proof that a dependency cannot serve all three hosts.
- A fix ships with a `node --test` case in `test/` that fails without it, and fails for the guard under test
  ([test practice](test-practice.md)). Never weaken a test, check, or hook to pass.
- What a script can check becomes a test or a check, not a sentence in a skill or agent.
- Treat recurring token cost as a design constraint. Before adding a prompt, model call or retry, check
  whether existing evidence or deterministic code can do the job. Keep required verification intact.
- A hook lets the action run when it cannot read its input: a hook never breaks a session.
  Only a guard documented to refuse, such as the [merge guard](hooks.md#merge-guard), refuses instead.
- A reader that cannot read says which read failed. It never passes off an empty value, a default, or the next layer's
  value (team, project, machine, personal) as the answer; its caller refuses, or uses a fallback knowing the read failed.
  A session's own commands read under the same rule: never send a read's error stream to `/dev/null` when its emptiness
  will be reported as a fact or passed to another agent, because an unreadable path and an empty result print the same
  nothing, and only that stream tells them apart.
- Plugin text names no project, project path, person, or bare slash command; a project's rules live in its own `.aidrian/`.
- The harness is provider agnostic: shared rules, code, and config assume no one host.
  Claude Code, Codex, and OpenCode 2.0 and later are today's hosts. OpenCode runs nonblocking hooks and both Stop
  routes, which share one idle callback, with optional tool guards ([its limits](providers/opencode.md#limits)); others,
  such as DeepSeek Code or Kimi Code, may follow.
- `mcp__<server>__<tool>` is the standard format for naming an MCP tool in permissions and config.
  A host that names tools or events differently gets a translation layer that maps to the standard;
  the difference never spreads into shared code.
- A host-specific behavior lives in a translation layer: one adapter a host in `lib/hosts/`, one a tracker in `lib/trackers/`,
  and one a code forge in `lib/forges/` ([Adding a host, a tracker, or a forge](providers/adding-a-host.md)).
  For agents it is `providers/`, `agent-addons/`, and a generator in `scripts/build.mjs` ([Adding a provider](agent-sources.md#adding-a-provider)).
  `test/host-coupling.test.mjs` fails on shared code that reads a host's variable or branches on its tool,
  and `test/forge-coupling.test.mjs` on shared code that imports a forge adapter, runs gh, or builds a GitHub route.
  A doc states which hosts a feature is verified on, as the Host column of [hooks.md](hooks.md) and `docs/providers/` do.
  A claim about what a host does carries no version at all, a minor line as much as a patch: unscoped it is falsifiable
  against the host of the day, where one scoped to a release is true forever and so goes stale unread rather than false.
  A record of what was observed keeps the version it was read on, as the Verified column and the trial sections of
  `docs/providers/opencode.md` do. A live probe records its own in
  [§ Live probe readings](providers/opencode.md#live-probe-readings) and names that release from the run rather than
  writing it in; `node scripts/opencode-proof-readings.mjs` says which rows were taken on another release and which
  were taken on this host and failed. No job starts such a probe, so a reading older than the host in front of you is
  an untested claim, not a check.
- Support what shipped in about the last five years: current macOS, Linux distributions, shells, Node, and git.
  An older or stripped-down platform, such as an old macOS or BusyBox, gets no fallback, version note, or gate.
  A review finding that only such a platform meets is out of scope: answer it with this rule, and change nothing.
- Keep each mechanism small. When review keeps finding edge cases of one mechanism, simplify or remove it,
  or state the residual in the pull request; never add a gate for every case. A round whose findings all read
  "reuse what X already does" or "X already records this" is that rule arriving: delete the second copy and defer
  to the first, which closes them together, rather than patching the copy for another round.
- A change to a surface updates that surface's doc in the same branch, and [agents-and-skills.md](agents-and-skills.md)
  when an agent or skill is added, renamed, or removed. Correcting a claim that went stale searches for what a reader
  would conclude from it, not only for the sentence that states it: the same claim also stands as a consequence, or as
  an omission where the corrected condition is left out, so a search by the old wording alone reports too few instances.
- A pull request never changes the version: the release workflow raises it on main after the merge, at the level
  the pull request's Conventional Commit title calls for ([Versions](contributing.md#versions)).
- `aidrian test changed` passes before a push; CI runs the commands of `npm run check` on the pushed head, the tests in
  six jobs a Node version ([Build and check](contributing.md#build-and-check)), and every `Check (Node N)` is green before ready.
- On every host, the session that opens a pull request owns it to the end: it runs the review loop and marks it ready as
  [`github.markReady`](config.md#keys) says, whatever opened the draft, `pr-write` or a bare `gh pr create --draft`.
  On Claude Code and Codex it then merges it through `pr-auto-merge` once every review signed off and every check is
  `SUCCESS`, without asking Adrian. On OpenCode it does the same when the gate's host row passes, as with this
  repository's own install, which asks for session guards; where the gate refuses for the host alone, as in an install
  that asks for none, it reports the reviewed head for Adrian to merge.
  Where that gate or the [merge guard](hooks.md#merge-guard) refuses, as for a guarded path such as a workflow,
  knowledge, or a guard rule, or a pull request an earlier session in a handoff chain marked ready, the session never
  works around it. A refusal it can clear, such as a timed-out read, a pending check, or open review work, it retries
  or clears; one that needs Adrian's review, such as a guarded path, it reports with the gate that refused and the one
  command Adrian runs, `gh pr merge <n> --squash --match-head-commit <sha>`. A handoff brief carries the ownership to the next session,
  which asks the gate again: a ready state it inherits is never permission to merge.

## This repository's knowledge

`.aidrian/knowledge/10-harness.json` indexes `docs/`, with this page as its one `always` doc.

- A new `.md` file under `docs/` needs its entry there, or `npm run check` fails.
- A doc is tagged only when every task of that tag needs it whole, within the [budget](config.md#knowledge-budgets).
  The per-surface docs, such as `hooks.md` and `config.md`, stay untagged, and search finds them by summary,
  so a summary names the rules and commands a search would use.
- No file under `docs/` is named `agents.md` or `claude.md` in any case: on a case-insensitive disk,
  Claude Code loads it into every session that reads a file in that folder.
- Every relative link under `docs/` names a tracked path, and its anchor a heading of that page or an explicit
  `<a id="...">` tag there, which is how a pointer names a bold lead-in that is no heading.
  `test/repository-contracts.test.mjs` holds all of them; an absolute URL it never reads.

## The plugin's tools for this work

- `worktree-new` starts a task; `worktree-cleanup` removes the worktrees whose pull request merged.
- The `harness-mechanic` agent changes the plugin; `harness-librarian` changes `.aidrian/`.
- `harness-health` ranks what to fix from the dispatch log, and `aidrian report` gives the detail.
- `lesson-triage` routes the lesson inbox: `target: plugin` lessons become plugin fixes, `target: project` lessons
  become changes to this repository's `.aidrian/` or docs. Only a person starts it, in a session opened for it.
- `pr-write`, then `pr-review-loop`, to open and answer a pull request.
