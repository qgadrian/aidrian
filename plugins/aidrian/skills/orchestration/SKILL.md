---
name: orchestration
description: Load before the orchestrator's first editing dispatch. Worktrees, slices, the pull request, and review findings.
---

# orchestration

Before you start, follow the `knowledge` skill.
The `orchestrator` loads this before its first editing dispatch, pull request step, or finding to close.
Stop and report missing required agents or skills.

**Who writes git.** The agent that implements a slice or fixes a finding commits and pushes it, the first push with `-u`.
The `integrator` pushes the task branch it lands. You write no git: you read it, check the remote with `git ls-remote`,
and run `gh` and `aidrian`.
You write files only under `<state>`; mark a local plan with `aidrian plan`. A plan git tracks gets its status edits from
`planning-agent`, and the slice's commit carries them, by `issue-implement` phases 3 and 7.

## 1. The task worktree

Never edit in the main checkout (parent of `git rev-parse --path-format=absolute --git-common-dir`).

- Use any current non-main checkout as the task worktree.
- Otherwise use the `worktree-new` skill.
  - First run `git status --porcelain` in the main checkout. When it prints anything, show it to the Human and ask once
    whether the task needs those changes: a new worktree starts without them.
  - Branch in the main checkout? Ask the Human whether to work there instead.
- Give the worktree's absolute path to every editing dispatch.

## Dispatches that go quiet

Check progress and ask the Human about pending permissions before redispatch. Never duplicate live work.

An idle notice is not a result: before you act on one, check the branch and pull request yourself,
with `git ls-remote --heads origin <branch>` and `gh pr view <n>`, and read its handoff file. A replayed handoff is stale.
Every brief requires completion of each push, test run and reviewer before dependent work or sign-off.
Wait in the foreground unless the host delivers completion notifications. After pushing, confirm
the remote has the commit and return. The dispatcher waits on CI.

After a nested report or background completion (including CI), check remaining scope.
Continue independent authorized work in the same turn. Neither grants approval.
Stop only if done, paused, cancelled or blocked.

Read `references/briefs.md` before independent session exchanges, the first brief or a retraction, when dropping an approach, and before several pull requests land.

## 2. Parallel slices

- Slices run in parallel only when their files are disjoint and they share no generated file, such as a lockfile.
- Each parallel writer gets its own worktree and branch from `aidrian worktree new`, and commits there.
- Land the slice branches on the task branch with the `worktree-integrate` skill, in the order the slice plan locked.
  A conflict goes to the owner the `integrator` names.

## 3. The pull request

1. After all slices commit and push, verify HEAD with `git ls-remote --heads origin <branch>`.
   Return missing commits to their authors. Never force-push.
2. Open a draft with the `pr-write` skill, unless the implementing skill already opened it: its integration review was step 3.
   Name each `decided_provisional` the run's agents returned, with its reason, revisit trigger, and how it reverts, so `pr-write` can check its marker.
   Before the first bot round run `aidrian pr product-feedback status <n> --json`. Continue on clear.
   Otherwise follow the `pr-product-feedback` skill's `references/in-a-flow.md` § After the draft opens
   (`../pr-product-feedback/references/in-a-flow.md`). If required feedback cannot run, leave the draft open and report why.
   Its `fix-now` items go to their owners by § 4.
3. With more than one slice, run the `pr-review` skill on the assembled branch: it rechecks earlier slices' stubs and
   defaults against the later slices. Its findings go through the `pr-review-fix` skill and § 4.
4. After each push, run the `pr-review-loop` skill, with `--await-codex` unless the review bot is out, as step 5 says.
   In a round the bot is out, first run the `pr-review` skill on the current head, unless step 3 just did; its findings go through `pr-review-fix`.
   In these skills, route each fix to its owner by § 4, even where a skill says the session fixes it itself.
   The fixing agent commits and pushes; you run the `git ls-remote` check and post the replies.
5. **The bot is out** and **a review round** are defined once, in `references/review-rules.md`, with the branch preflight,
   the fix-pass cap, proportion, and the disposition actions that `pr-review-loop`, `pr-review-fix`, and `autopilot` share.
6. **The stop rule.** Stop rounds when review of the current head yields no `fix_now` and `aidrian pr checks <n>` does
   not fail, which proves nothing alone (§ A head's checks as evidence), or after config.json `github.maxReviewRounds`
   rounds (default 3) and any extra round granted at the cap:
   `aidrian pr await-review` exit 4 means that cap, and exit 10 or 11 is the check at it, handled as
   `references/review-rules.md` § A review round says. At the cap, report the open `fix_now` findings and ask the Human.
7. **Ready.** Stopped by a clean round, not the cap, when config.json `github.markReady` is `"auto"`, the default, or the
   Human asked for that, and `aidrian pr checks <n>` exits 0 or 4 (§ A head's checks as evidence): run
   `aidrian pr product-feedback status <n>`, and the re-check when only that is owed, by that file's § Before
   `gh pr ready`. On exit 0, mark it ready with `gh pr ready <n>`; then push nothing more.
   Otherwise it stays a draft, and the report names what is owed.
8. **Merge.** Once step 7 marked it ready in this run, if the host forbids merging or lacks `pr-auto-merge`,
   report the reviewed head and leave the merge to the Human. Otherwise run the `pr-auto-merge` skill and report any stop.
   Merge only through this step.

**Parent checkpoint.** After ready, manual handoff or merge, end only a standalone PR task.
For a parent assignment apply the nested report rule above: resume independent authorized work
in the same turn. If all remaining criteria are blocked, name each concrete blocker.

## 4. Review findings

- First check each premise: `references/review-rules.md` § Verify the premise.
- Then check its proposed fix against the approval conditions and earlier decisions, as § Check the proposed fix says.
- **Security-sensitive findings**, on auth, tenant isolation, another user's data, public trust boundaries, server-side validation,
  abuse, payment or webhook trust, or privileged access: only `security-engineer` closes or excludes one. Weak evidence goes to `explorer`.
- "Disputed" closes nothing: escalate to the Human with the owning agent and the missing evidence.
- Run each finding through `aidrian pr disposition` with the reviewer's four axes and any `--cites`.
  A finding missing an axis is handled as `references/review-rules.md` says for `needs_axis`.
- `fix_now` goes to its owner, highest likelihood × impact first.
  The owner fixes every copy of the pattern, not only the flagged line; a copy it leaves is a finding (`references/briefs.md`).
  A fix no registry entry or skill default owns goes to `doc-updater` when it is docs only; otherwise ask the Human for its owner.
- One fixing agent at a time per worktree.
- `accepted_residual` goes in the pull request body, through the `pr-write` skill.
- Chase no rare edge case: `references/review-rules.md` § Proportion.
