# Agents and skills

Every agent and skill the plugin ships, grouped, with what each does.
To edit one of the plugin's own agents, see [agents.md](agent-sources.md).
On [OpenCode](providers/opencode.md#limits), the plugin offers `knowledge`, `adr-writer`, `lesson`, `harness-health`,
`session-handoff`, `session-continue`, `worktree-new`, `worktree-cleanup`, `challenge`, `persona-audit`,
`planning-agent`, `initiative-agent`, `agent-issue-writer`, `plan-review`, `quorum`, `design-import`, `knowledge-update`, `specialist-review`, `issue-verify-ac`, `pr-write`, `pr-screenshot`, `pr-review-loop`,
`worktree-integrate`, `pr-review`, `pr-review-fix`, `orchestration`, `issue-implement`, `plan-implement`,
`pr-product-feedback`, and by explicit request `issue-plan`, `visual-brief`, `decision-review`, `harness-setup`,
`persona-audit-triage`, `skill-writer`, `pr-auto-merge`, `pr-merge-when-green`, `lesson-triage`, and `autopilot`.
For example, ask “Load the visual-brief skill by ID and summarize this change.”
Of 40 skills, 29 appear initially, ten load only by ID and one is absent. Loading grants no authority.
Both merge skills are offered so a session reads the correct refusal rather than improvising one: the merge gate
refuses on OpenCode for want of the merge guard, and offering them changes nothing about that. There each is
delivered as a [replaced body](providers/opencode.md#attended-skills) with no merge step in it, no wait, and no
merge command handed over, since on that host a tool guard stops one only where the install turned tool guards on,
which are off until it does, and neither body establishes that a merge is safe.
`pr-auto-merge` runs one fixed command, with nothing substituted into it and nothing for
anyone to fill in, and so answers only for the pull request of the checkout it runs in, reporting the identity
that answer names; `pr-merge-when-green` runs none and reports no identity, because on that host it can neither
wait nor judge the checks. It stays offered because it is the only person-facing text at the moment its ID is
named, and the only text anywhere saying this host cannot judge the checks; a waiting command with validated
input is tracked separately.
`lesson-triage` is delivered as a replaced body for the other reason a body exists on that host: the lesson inbox
is one store every project on the machine writes into, and the shared steps put words taken from a lesson's title
and note on a `git grep` line, a lesson's evidence on a `--link` argument, and run the command a stored `expect`
line names. The replacement reads the inbox, decides each end, and records only the two that need no written
reason, a duplicate merge and a tier, substituting a lesson id and nothing else; an `issue` or `rejected` end,
the triage record and a wrong `target` are reported with their ids for the Human, the first two because each
carries the lesson's own words and the last because changing a target moves the lesson to another project's store,
which only lands correctly when run from the checkout that owns it.
`autopilot` is delivered as a replaced body for the merge skills' reason: its phase 4 merges and marks a pull
request ready, and the gate refuses there. What differs is that it has work to do on that host — phases 1 to 3
run through skills the catalog already offers — so the body keeps them, stops at the draft, and reports, with the
Human attending every phase and answering what the shared steps would have settled for themselves. Its report
never recommends a merge or names one as the next step, since the stop establishes nothing about the checks, the
rounds or the findings it has just listed. The shared `--continue` launch, which takes over work under way, does
not run there at all: that host keeps no transcript of the work under way and no continuation route, so the body
says so and stops rather than improvising a takeover. It runs one command, the shared skill's own
`aidrian push-preflight`, before any phase, because that host answers `unknown` for push permission and the kept
phases push and publish. A merge then
needs a checkout on a host that delivers the merge guard; that is a condition on the host and not on a session,
because `issue-implement` can publish a draft from OpenCode, so the session that opened the pull request may be
the one forbidden to merge.
The one absent skill is `project-autopilot`: `capabilities.projectStart` is unavailable and every issue of a run
needs a session of its own that nothing there can start, so there is no partial outcome to report honestly.
[Attended triage](providers/opencode.md#attended-skills) requires unchanged `confirm` settings, separate Human
approvals and the required owners. Skill maintenance covers only read-only audits without saved cases,
renames and retirements with all required checks. Stop before edits needing comparisons.
For attended product feedback, export the read-only `aidrian-product-manager`.
The Human handles limited posts and Human decisions in an independent shell.
For attended pull requests, export the required reviewers first. Also export `aidrian-doc-updater`
when decision markers need the new pull request number. The Human merges on OpenCode.
Attachment uploads cannot be undone. `pr-screenshot` needs explicit confirmation of the files, repository
and destination before publication. The OpenCode probe simulates uploads only.
Specialist review needs a listed reviewer. For read-only acceptance checks, use `--writeback never`.
For plan critique, [export the planning agent](providers/opencode.md#optional-agent-definitions) as
`aidrian-planning-agent`. A required gate also needs its own specialist.
[Plan quorum](providers/opencode.md#supervised-plan-quorum) can start inside `plan-review` and defaults to external Codex for B.
For agent-only runs, configure B as an agent and export both adversaries and a separate judge.
Design imports need both `aidrian-design-source-explorer` and `aidrian-planning-agent`.
For delegated issue drafts, export `aidrian-agent-issue-writer` separately. Native issue creation is unverified.
Knowledge updates use `aidrian-explorer` for local docs and code, and `aidrian-github-archaeologist` for GitHub history.
A person starts the fresh session to resume a brief.

## Agents

For issue and local-plan work, plan guidance and index changes with the code that needs them.
Direct and dispatched implementers give reviewers `knowledge_application` (rule, example and decision per
surface) and `docs_impact` (paths and reason, even when none). Reviewers check behavior and guidance against
the working tree before commit; [declared reads](knowledge.md#compare-declared-reads) alone cannot earn approval.
These are shared instructions for Claude Code, Codex and OpenCode, not host-enforced reads.

Claude Code names each agent `aidrian:<agent>`, and Codex `aidrian-<agent>`.
OpenCode uses `aidrian-<agent>` for the roles a user installs, by
[managed global setup](providers/opencode.md#managed-global-setup) as the ordinary route, or by
[manual export](providers/opencode.md#optional-agent-definitions) for the custom configurations that setup declines,
which reads every role but `aidrian-coordinator`; that one is made by the install itself, and a configuration the
install declines reaches it only through the
[profile export](providers/opencode.md#coordinated-sessions-and-personal-settings), on that section's terms.
A role no install put there is absent, so a skill that reaches for it on this host says so instead of running.
A project's own agent wins over the plugin's for the work it covers: [Project agents](knowledge.md#project-agents).
Each table is one [group folder](agent-sources.md#groups) of the plugin's agent sources.
The agent that builds or fixes a change commits and pushes it; the orchestrator never writes git.
That agent returns once the remote has its commit, and the session that sent it waits on CI.

| Coordination | What it does |
| --- | --- |
| `orchestrator` | Splits work and routes each part to the right agent. Never edits or writes git. |
| `integrator` | Lands slice branches in order onto one task branch. |

| Planning | What it does |
| --- | --- |
| `planning-agent` | Writes a complete local plan before the build. |
| `architect` | Designs boundaries and interfaces before the build. Read-only. |
| `initiative-agent` | Breaks a broad goal into ordered tracker issues. Read-only. |
| `agent-issue-writer` | Writes tracker issues with exact scope and checks. |
| `explorer` | Maps flows, call graphs, tests, and edge cases. Read-only. |
| `github-archaeologist` | Explains why code changed, from its history. Read-only. |

| Build | What it does |
| --- | --- |
| `backend-developer` | Builds backend and API work. |
| `frontend-developer` | Builds UI: components, state, accessibility; stack facts come from knowledge. |
| `doc-updater` | Fixes stale docs when no code change is involved. |

| Review and quality | What it does |
| --- | --- |
| `code-reviewer` | Reviews code for bugs, trust boundaries, code nothing uses, and missing or misleading tests. Read-only. |
| `critic` | Finds missing cases, unstated assumptions, docs drift, and simpler alternatives. Read-only. |
| `security-engineer` | Reviews trust-boundary work, with a fix for each finding. Read-only. |
| `helper-scout` | Finds existing helpers a change could reuse. Read-only. |
| `e2e-runner` | Runs end-to-end tests and triages each failure. |

| Product and design | What it does |
| --- | --- |
| `product-manager` | Checks work against the product rules. Read-only. |
| `designer` | Builds UI presentation: layout, consistency, and polish. |
| `ux-specialist` | Fixes friction in the product's main flows. |
| `ux-researcher` | Finds confusion on activation and marketing pages. Read-only. |
| `design-source-explorer` | Classifies a Claude Design export and writes its import. |

| Support and growth | What it does |
| --- | --- |
| `support-agent` | Answers support tickets from documented answers. |
| `feedback-synthesizer` | Turns feedback into ranked themes. |
| `marketing-orchestrator` | Combines the marketing agents below into one answer. Read-only. |
| `growth-hacker` | Designs small growth experiments. |
| `content-creator` | Drafts posts and landing copy. |
| `seo-specialist` | Finds search opportunities. Read-only. |
| `ai-citation-strategist` | Helps AI answer engines cite the product. Read-only. |
| `brand-guardian` | Keeps messaging clear and consistent. Read-only. |

| Harness | What it does |
| --- | --- |
| `harness-librarian` | Sets up a project's `.aidrian/` folder and writes its knowledge docs. |
| `harness-mechanic` | Maintains this repository. |

## Skills

Claude Code runs each skill as `/aidrian:<skill>`. In Codex, select a skill from the catalog or ask for it by name when it supports implicit invocation.

| Coordination | What it does |
| --- | --- |
| `orchestration` | The orchestrator's steps for worktrees, slices, and pull requests. It merges only when this run marked the pull request ready and `aidrian pr auto-merge --check` exits 0. |
| `autopilot` | Runs one task unattended to a reviewed pull request, or takes over a session under way with `--continue`. Merges only when `aidrian pr auto-merge --check` exits 0. |
| `project-autopilot` | Runs a whole tracker project unattended, one fresh `autopilot` session per issue, after one attended first turn that names every blocker. Writes the tracker only as `aidrian project report` owes. Merges the run's pull requests itself only [when the Human asks](config.md#when-the-human-asks-a-runs-driver). |
| `session-handoff` | Writes a brief so a fresh session can resume the work. |
| `session-continue` | Resumes work from a handoff brief. |

| Planning | What it does |
| --- | --- |
| `planning-agent` | Writes or revises a local plan file. |
| `plan-review` | Critiques a local plan. An unmatched explicit issue key or URL stops the review. Without an explicit issue or path, lookup can fall back to the branch, then the newest incomplete plan. The Human approves each change. A gate stops re-running once it adds only minor findings, which go to the code review. A required check with no way to run it blocks the plan, and a fixture, helper, or tool nothing uses, or that the project already has, is overbuild. With `--findings-only` it asks nothing. |
| `issue-plan` | Creates or revises an issue plan. Only the Human starts it. If unavailable, `plan-review` points to a session where `issue-plan` is available rather than substituting the local planner. |
| `initiative-agent` | Breaks a broad goal into a project of ordered tracker issues. |
| `agent-issue-writer` | Drafts or creates tracker issues for agents. |
| `challenge` | Tests a plan against the docs and code, one question at a time. |
| `quorum` | Stress-tests a plan, decides between options, or recommends a product decision for the Human to approve, now or, where a team set it, as review later, with cited cases and a ruling. |
| `adr-writer` | Writes an architecture decision record. |

| Build | What it does |
| --- | --- |
| `issue-implement` | Builds one issue to a draft pull request. A closure criterion proven by other tests changes without the Human. |
| `plan-implement` | Builds a reviewed local plan to a draft pull request. A plan with several slices starts only once a plan review of its current text cleared it, and runs that review when there is none. A closure criterion proven by other tests changes without the Human. |
| `design-import` | Turns a Claude Design export into a design import and plan. |
| `worktree-new` | Shows the plan first. Creation and any branch reuse need approval for that exact plan. Creation runs the project's configured bootstrap. |
| `worktree-integrate` | Lands slice branches in order onto one task branch. |
| `worktree-cleanup` | Removes the task worktrees whose work merged. |

| Pull requests | What it does |
| --- | --- |
| `pr-write` | Writes a pull request title and body from the real diff. |
| `pr-screenshot` | Attaches screenshots or files to a pull request. |
| `pr-review-loop` | Takes each review comment to a fix or a reply with evidence. It merges only when this run marked the pull request ready and `aidrian pr auto-merge --check` exits 0. |
| `pr-merge-when-green` | Merges once every check is final and passes. The Human starts it; only the Human, or `pr-auto-merge`, runs its steps. |
| `pr-auto-merge` | Merges a pull request no Human asked to merge, only when this run marked it ready and [`aidrian pr auto-merge --check`](config.md#when-it-is-on) exits 0. A project run's driver also takes it [when the Human asks](config.md#when-the-human-asks-a-runs-driver). |

| Review and quality | What it does |
| --- | --- |
| `pr-review` | Reviews a pull request with the right agents. Posts no comment: the [summary comment](review.md#publishing) of `aidrian pr review` is the one to read. |
| `pr-review-fix` | Fixes the findings of a `pr-review` round. |
| `specialist-review` | One agent reviews the current branch's changes. |
| `issue-verify-ac` | Checks one issue's acceptance criteria against the code. |
| `persona-audit` | Walks the product as one of its [personas](personas.md), like a user test, and reports what they hit, with owners. Read-only. |
| `pr-product-feedback` | Walks a pull request as its personas, has `product-manager` read its diff, and posts both as one comment. Feedback, never an approval ([Product feedback](personas.md#product-feedback-on-a-pull-request)). |
| `persona-audit-triage` | Takes each persona-audit finding to a decision with the Human: an issue, a fix, a duplicate, a drop, or later ([Triage](personas.md#triage)). |

| Briefs | What it does |
| --- | --- |
| `visual-brief` | Creates a standalone HTML brief to summarize sources, review a change, compare options, or explain how something works. Run explicitly. |

| Harness | What it does |
| --- | --- |
| `knowledge` | Loads the project's rules. Every agent preloads it. |
| `knowledge-update` | Adds or refreshes knowledge docs from evidence. |
| `lesson` | Captures a session lesson into the inbox. |
| `lesson-triage` | Routes each open lesson to a fix. Only the Human starts it in a dedicated session with the skill. If unavailable, `harness-health` points to such a session; `aidrian lesson list` only lists pending lessons. |
| `decision-review` | Goes through the decisions agents made alone with the Human: keep, undo, or change each. Only a person starts it. |
| `harness-health` | Explains the top problems in `aidrian report health`. |
| `harness-setup` | Sets up a project in one guided session through `harness-librarian`; on a set-up project, runs `harness-health`. |
| `skill-writer` | Creates, updates, audits, renames, or retires a skill. |

### Visual brief

Invoke `/aidrian:visual-brief` in Claude Code or select `aidrian:visual-brief` from the Codex catalog. Give it a question and any
sources, audience, time window or revision, or local destination. For direct use on any host with source reading, local writing,
and private file delivery, supply the [visual-brief skill folder](../plugins/aidrian/skills/visual-brief/) and explicitly request
its workflow. The deliverable is one local HTML file with a short account of completed and unavailable checks. The pre-delivery
checks cover offline markup and common credential patterns, with a manual fallback when Node or command execution is unavailable.

Model-free probes verified Claude Code 2.1.329 plugin inventory and Codex 0.171.0 enabled catalog discovery and omission from the
implicit prompt. Native runtime activation remains unverified on both hosts. A direct run using supplied skill files produced
and privately delivered a brief. Chrome 157.0.8103.79 verified isolated offline preview, narrow and wide reflow, internal anchors,
keyboard focus, and print reading order. A static fixture also exercised native disclosure toggling.

For a system overview, the skill traces the normal entry point through success and a meaningful stop, fallback, or retry.
The brief starts with the parts and their handoffs, then uses an example to illustrate a path.

#### Quality check

Use this synthetic prompt and packet to check editorial quality when needed.

> Which intake window should the library's returns nonprofit use for next month's Saturday pilot? Write a decision brief for
> the site coordinator using the three supplied source notes only. Deliver one local offline HTML file. The coordinator needs
> the recommendation and why on the first screen, a visual comparison of the options, and a practical decision for the next
> Saturday. Cite material claims with locators. Dates, organization and figures in this packet are synthetic.

- **Pilot tally, Observed visits.** Four comparable Saturdays under the current three-hour schedule recorded 96 visits at
  09:00–10:00, 168 at 10:00–11:00, and 144 at 11:00–12:00. The tally covers 408 visits, with no count of unique visitors or visits outside those hours.
- **Staffing roster, Volunteer cover and Opening duties.** The guaranteed pair works 09:00–12:00. The budget covers either
  09:00–11:00 or 10:00–12:00. The coordinator needs 20 minutes for setup. The early start depends on an unapproved paid shift before
  09:00. For the later start, setup fits at 09:40–10:00 during guaranteed coverage.
- **Access notes, Arrival constraint and Trial policy.** Seven voluntary comments named the 09:00 hour as the only practical
  arrival period. The cards are unmatched to the tally, and the number of unique visitors with this constraint is unknown.
  The coordinator can authorize up to four 09:30 appointments per Saturday. Demand and capacity are untested. Collect wait-list
  and repeat-slot information before deciding whether to keep the schedule.

Check that the first screen recommends 10:00–12:00 under current staffing and flags the access cost of losing the 09:00 hour.
Verify the 264 and 312 historical visits within the two windows and check that the brief labels them as historical footfall.
The visual should help compare staffing, visits, and access. Each claim should lead to its source. The next-Saturday action should
bound any appointments to the authorized trial and gather evidence for the later decision. Apply the skill's release checks to the final file.
