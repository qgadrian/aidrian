# Phases 1 to 4: workspace, slice plan, slices

## Phase 1: workspace

1. The branch is the issue's branch by `references/tracker.md` in the `knowledge` skill: on Linear its `gitBranchName`, as it is;
   otherwise, or without one, the branch format the project's `issue_tracker` knowledge names, else the `knowledge` skill's default.
2. Follow the `orchestration` skill § 1 with that branch and `--base origin/<base>`.
   - An existing worktree for the branch: `git -C <path> status --porcelain` and `git -C <path> log -1 --oneline`.
     Clean and at the branch tip: use it. Dirty with unrelated changes, or diverged: stop and ask.
   - The `worktree-new` skill asks before it reuses an existing branch. A new name the Human picks becomes the target branch.
   - A blocked result: relay its reason and next step, and stop.
3. **Move the issue to In Progress**, the tracker's step for it. This session does it, never an agent, and only when work has not started.
   Already started: skip it, so a resumed run never writes twice and a status never moves back.
   Use the status the project's `issue_tracker` knowledge gives. When Linear rejects the name, find the team's `started` state
   with `list_issue_statuses` and try once more. When the guard refuses the write and names a read, call that read once,
   then send the write again, by `references/tracker.md` in the `knowledge` skill. Never resend the refused write without first making that read.
   A failure goes in the report; it never blocks the run.

## Phase 2: slice plan

Every non-trivial issue gets a slice plan, even when the issue carries an agent action plan.
A chore, a docs-only change, or a one-file refactor with no behaviour change may be a single slice.
A single slice still gets its review, its verification, and its hooks.
A slice's closure criterion changes during the run only as the `orchestration` skill's `references/review-rules.md`
§ A closure criterion proven elsewhere says; the issue's acceptance criteria and non-goals never change there.

1. A fresh plan from phase 0: use its slices, order, and verification. A load-bearing open question in it: stop and ask.
2. Otherwise dispatch `planning-agent` in the foreground with: the issue summary (goal, scope, acceptance criteria with ids,
   non-goals, constraints, dependencies), the agent action plan as it is, the workspace from phase 1,
   the snapshot's `updatedAt` for `ticket_updated_at`, and the path `<state>/plans/<key>-implementation.md`.
   It writes a decision-complete plan in its schema, or returns `blocked`.
3. **Preview gate.** A plan with a new schema, an irreversible migration, a change to data-access rules, wider privileged access,
   or a change to a shared wrapper the project's knowledge protects: show the Human the plan before any implementation.
4. Acceptance criteria silent on a behaviour the code must invent, such as error copy, defaults, retries, limits, ordering,
   or page size: stop and ask one question that covers every gap. Never invent product behaviour.

## Phase 3: one slice at a time

Slices run in plan order. Slices with disjoint files may run in parallel by the `orchestration` skill § 2.
The review-only `INTEGRATION-REVIEW` slice never enters this loop: phase 7 runs it once the draft is open.
For each slice:

1. **Plan state.** Read the plan again and set the slice's `status: in_progress`. Step 9 sets `status: complete`.
   On a local plan, run `aidrian plan set <plan> <slice> in_progress`: it changes that line alone, and prints it.
   Exit 2 changed nothing and says why: fix what it names, or hand that edit to `planning-agent`.
   The plan records no commit SHA: `git log` finds a slice's commit by its subject.
   When git tracks the plan file, as a design import's, the plan is one of the slice's files and goes in its commit;
   under the `orchestrator`, `planning-agent` makes this edit and step 9's.
   The plan file is the record a resumed run trusts.
2. **Scope gate.** A directive from a knowledge doc that contradicts the issue's non-goals or leaves its files to modify
   is a `scope_collision`: stop and ask, citing both.
3. **Owner.** An agent that can edit files: the issue's agent action plan, else the `knowledge` skill's agent rule, whose fallbacks here are
   this plugin's: `backend-developer` for server code and data, `frontend-developer` for client code and UI state,
   `designer` for presentation, `ux-specialist` for flow friction.
   A trust-boundary slice goes to the owner of its surface, such as `backend-developer`; `security-engineer` cannot edit,
   so it is the slice's required reviewer in step 6. No owner fits: stop and ask.
   When the slice may add a helper, run `helper-scout` first; its result is advisory.
   **Support work gate.** Before any dispatch that adds a fixture, test helper, or tool the reviewed plan does not hold, steps 4, 7, and 8
   included, answer with evidence: does the project already have one, and what cannot finish without it?
   Already there: use it. Nothing needs it, neither a slice, existing code, nor the request itself: drop it.
   Otherwise it is a plan change: `plan-review` runs on it before the dispatch.
4. **Dispatch a fresh agent** with the brief from the authority contract, plus:
   - the `knowledge` skill's `references/application.md` contract: establish expected tags before dispatch,
     name the surface and checkout, and require the owner's pre-edit comparison and application evidence;
   - the closure gate: the commands the project's `testing` knowledge names for the changed files pass, and the docs it makes stale are updated;
   - when to escalate: scope grows past a small gap phase 4 lets it fix, product truth or a type is missing,
     a trust boundary or shared wrapper changes, or a hook would need bypassing;
   - tests first where practical. An exception goes in `compliance` as `tdd_exception: <reason>`, with the closest regression test;
   - implement and verify only, no commit yet; list each changed file in `pending_commit`.
5. **Check what landed.** Before the slice's first dispatch, keep `git -C <worktree> rev-parse HEAD` as the slice base.
   After each dispatch:
   - Before review check the current implementation handoff and repeat the coverage comparison by that contract.
   - `git -C <worktree> status --porcelain` matches the return's `pending_commit`. A file missing from either side:
     one retry with the same owner, then stop.
   - The commit-count guard: `git -C <worktree> rev-list --count <slice base>..HEAD` equals what the dispatch allowed, 0 or 1.
     More is an overstep: stop, list the extra commits, and put each one through its skipped review and verification first.
6. **Review, before the commit.** The slice's diff is `git -C <worktree> diff <slice base>`, the index and the working tree,
   plus the untracked files `git -C <worktree> ls-files --others --exclude-standard` lists.
   Each reviewer's brief says that this work is uncommitted, so it reads and tests the working tree, not a commit.
   Include the owner's evidence for independent review of conventions and guidance under `references/application.md`
   in the `knowledge` skill. Require findings or a conformity explanation before commit.
   `code-reviewer` reviews it, running the full suite on the plan's last slice and the changed files' tests on the others,
   and in parallel `security-engineer` when the slice crosses a trust boundary or touches auth,
   sessions, tokens, tenancy, payments, webhooks, uploads, redirects, untrusted content, or privileged access.
   `architect` only when the shape changed materially or `code-reviewer` asks for it.
   When the plan's `## Risks` holds `Implementation notes from plan review:`, each reviewer's brief carries that list:
   the findings `plan-review` carried instead of revising the plan for them, to check against this slice's diff.
7. **Findings.** Take each through the `orchestration` skill § 4. Before a `fix_now` goes to the owner, check that
   the cited file or symbol exists as cited, that the preferred pattern appears in two other places or in a knowledge doc,
   and that the fix stays inside the acceptance criteria, or is a small gap phase 4 lets the slice fix.
   A finding that fails a check moves to residual risks,
   with `false_positive_on_reverification` and the reason.
   A security `fix_now` never moves on a failed check: only `security-engineer` closes it, as phase 5 gate 5 says.
   Send it the failed check; a finding it confirms goes to the owner.
   Send every verified `fix_now` of the round in one pass, never one dispatch per finding.
   Before a fix pass on support work, planned or not, answer step 3's gate again: a review that adds conditions never shows it is needed.
   The next review reads the slice's diff again, as step 6 defines it, never a commit range: the fixes are not committed yet.
8. **Verification.** The owner's handoff lists each command from its closure gate in `commands_run`, with its result.
   A missing or failing command goes back to the owner. A slice that touches a critical flow also gets `e2e-runner`,
   in the foreground and alone, on that flow.
9. **Commit.** Once the review is clean, set the slice's `status: complete` in the plan,
   a local one with `aidrian plan set <plan> <slice> complete`.
   Then the slice's own agent makes exactly one Conventional Commits commit
   with the planned subject and a `Refs <ref>` body line, and pushes it, the first push with `-u`.
   In a project run's issue session, the push is `git push origin HEAD:refs/heads/<branch>`, in a call of its own.
   The closing keyword goes in the pull request body, not in a commit.
   Its handoff lists the exact `git commit` and `git push` commands and `not_bypassed`, or `hook_failed`, in `compliance`.
   Run the commit-count guard again: one commit. A failed commit sets the status back to `in_progress`.
10. **Cycle cap.** At most two fix passes per slice, counting review findings, security verdicts, and test failures together.
    A third round with an open critical or high finding, an open security `fix_now`, or a failing test: stop.

## Phase 4: between slices

- Read the plan again. A remaining slice that now spans two owners, two commits, or unclear verification is split before its dispatch.
- Work found outside the issue goes to `agent-issue-writer` as a new issue; never widen the scope in silence.
  With config.json `review.fixSmallGaps` true, a gap whose fix is `trivial` on the table's cost axis is fixed in the
  slice that found it, before its commit, and the pull request body names it; a larger one still gets an issue.
  One first seen here goes into the next slice's brief; with no slice left, it gets an issue.
  Phase 3's escalation and step 7's scope check let such a fix through.
- **Re-size.** When the work has left the issue's files to modify, or no longer fits its size, check with the Human:
  go on, split, or defer. Record the new size and a one-line reason in the plan's frontmatter for phase 7.
