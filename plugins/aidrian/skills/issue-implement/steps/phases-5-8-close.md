# Phases 5 to 8: gates, push, pull request, report

## Phase 5: before the pull request

Check each gate in the task worktree: `git -C <worktree> rev-parse --show-toplevel` and `--abbrev-ref HEAD`
must name the worktree and the task branch.

1. Every implementation slice in the plan is `complete`, with passing verification in its handoff.
   `INTEGRATION-REVIEW` waits for phase 7.
2. The full suite the project's `testing` knowledge names passed on the branch's last commit, in a `code-reviewer` pass that ran it.
   No such pass, or a commit landed after it: dispatch `code-reviewer` once more on the delta, asking for the full suite.
   A change to a critical flow: `e2e-runner` on that flow, in the foreground and alone.
3. No doc the branch makes stale is left without its update.
4. No `scope_collision` is open.
5. Every slice that called `security-engineer` has its review back, with no security finding open whose disposition is `fix_now`:
   `security-engineer` confirmed each one fixed on the slice's next review. A disputed finding or a missing review blocks the pull request.
6. For a critical flow, every `critical_flow[].sign_off` is `approved` in the `product-manager` return from phase 0.
7. **Acceptance criteria coverage.** Every acceptance criterion id maps to a committed slice.
   A gap turns `Fixes <ref>` into `Refs <ref>`, and the report names the gap.

A gate that fails: fix and check again, or stop. Never skip to the pull request.

## Phase 6: push

Each slice's agent pushed its commit. Follow the `orchestration` skill § 3 step 1: confirm the last commit is on the remote.
A pre-push hook can run for minutes: the agent gives the shell call a long timeout, and checks `git ls-remote` before assuming a hang.
A rejected push stops the run.

## Phase 7: the pull request

Run the `pr-write` skill with:

- the branch, and the base from phase 0, passed explicitly so the pull request never targets the wrong branch;
- the closing line in the project's `issue_tracker` format: `Fixes <ref>` when the branch covers the whole issue, else `Refs <ref>`,
  such as `Fixes #123` on GitHub, where a bare `Fixes 123` links nothing;
- the slices and their commit subjects, the verification commands with their outcomes, and the acceptance criteria covered;
- the residual risks, and the accepted residuals;
- each `decided_provisional`, with its reason, revisit trigger, and how it reverts;
- each closure criterion change, with its kind, the tests that now prove it, and the break run;
- draft, unless the Human asked for a pull request ready for review.

The `pr-write` skill owns the title, the body, and the publishing.

**Integration review.** A plan with an `INTEGRATION-REVIEW` slice runs it on the draft, by the `orchestration` skill § 3 step 3:
the `pr-review` skill on the assembled branch, then the `pr-review-fix` skill for its `fix_now` findings, one commit per fix, pushed.
The review itself commits nothing. Set the slice's `status: complete`, with the review's verdict in `notes`:
on a local plan, `aidrian plan set <plan> INTEGRATION-REVIEW complete --note '<verdict, on one line>'`.
When git tracks the plan, `planning-agent` makes that edit under the `orchestrator`, and `doc-updater` commits it alone
with a `docs` subject and pushes it. `doc-updater` also makes the `pr-write` skill's commit of the pull request's number on the decision markers.
No slice owns either commit, and no other commit goes without an owning slice.

**Estimate correction.** Only when phase 4 recorded a re-size, after the pull request opens, make two tracker writes,
with the tools the `knowledge` skill's `references/tracker.md` maps:

1. One comment with the new size and its one-line reason.
2. One write that sets the estimate to the new size on the scale the project's `issue_tracker` knowledge gives,
   and patches the size wherever the description states it. Keep every other character of the description as it was.
   Skip it when the estimate and every size in the description already match.

A failed write goes in the report; it never fails a finished implementation.

## Phase 8: report

Write the report the skill's output section defines.

This skill ends at the draft, its integration review, and the report: the skill's result, not the session's last message. The caller owns what follows.

When no skill or agent above it runs the review loop, as on a direct run, the session owns what follows,
and the run goes on after the report.
Under config.json `github.reviewLoop` `"auto"`, the default, the session runs the `pr-review-loop` skill on the pull request right away,
as its own next step and not as a step of this skill. The loop's last step then marks the draft ready as `github.markReady` says
and, once it marked it ready, follows `pr-review-loop` step 7. If the host forbids merging or lacks
the merge skill, report the reviewed head and leave the merge to the Human. Otherwise run the
`pr-auto-merge` skill, which merges only when `aidrian pr auto-merge <n> --check` exits 0.
A `pr-auto-merge` stop on a path it never merges goes in the final report, as that skill's step 2 says.
Under `"ask"`, the session offers the loop and runs it when the Human asks.
A caller that runs its own review loop keeps it, so the loop runs once.
