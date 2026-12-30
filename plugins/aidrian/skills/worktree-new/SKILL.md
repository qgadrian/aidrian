---
name: worktree-new
description: Create a task worktree with `aidrian worktree new` and run the project's bootstrap. Use when a task needs one.
---

# worktree-new

A thin adapter for `aidrian worktree new`. The command owns the git and setup steps; never run them yourself.

## Inputs

- **Branch**: from the request or its issue, in the project's branch format, else the `knowledge` skill's default.
  When the request is too vague to name one, ask.
- **Base**: `origin/<defaultBranch>` from config.json unless the request names another ref.

## Run

Keep every call's output whole: never redirect it elsewhere, and report the printed JSON as it is.
The printed JSON is the record, so a create whose output went to a file or to `/dev/null` still makes the worktree but
records no link to that worktree, and no later run repairs it. The session then shows no worktree, or an older one it
or a session before it still links. The result is one line, so a trailing filter such as `| tail -20` keeps it and
records the link; one that drops the line, such as `| grep -v status`, loses it the same way a redirection does.

1. Plan first and show the result's `worktree_path` and `branch_mode`:

   ```bash
   aidrian worktree new <branch> --plan [--base <ref>] [--fetch]
   ```

2. Ask before you create:
   - `branch_mode: new`: Proceed or Cancel.
   - `reuse-local` or `reuse-remote`: the branch already exists. Ask Reuse, Choose another name, or Cancel.
   - Skip the question only when the caller already approved this exact plan.
3. Create: the same command without `--plan`. Add `--reuse-existing` only after a reuse was approved.
   The project's bootstrap command (config.json `git.worktrees.bootstrap`) runs inside the new worktree and can take minutes,
   so give the shell call a 10-minute timeout.
4. On `"status": "created"`, report `worktree_path`, `branch`, and `branch_mode`, and run every later command inside `worktree_path`:
   `git -C <worktree_path> …` or `env -C <worktree_path> …`, with files edited by absolute path. Never `cd` there: the host
   carries a `cd` into later calls, and the run record credits nothing inside a subshell `(cd …)` to the worktree.
   The wrapper moves only the command it runs: the calling shell still reads redirects and globs from where it is, so give
   those absolute worktree paths, and each pipeline stage that reads the worktree takes its own `-C`.
   Never move the whole session there with a host tool: the host asks a person first, which stops a session no one attends.
5. On `"status": "blocked"`, relay `phase`, `reason`, and `next_step` as they are.
   After a failed fetch, offer the same run without `--fetch`. Never delete what a failed run left: a failed bootstrap keeps the worktree.
   `phase: hooks` keeps it too, and no git hook can run in it: do what `next_step` says before anything else, and never
   commit from that worktree as it stands, since git would start no hook there and say nothing about it.

Worktrees go in `.worktrees/` at the repository root unless config.json `git.worktrees.dir` moves them.
The command never commits, pushes, opens a pull request, or moves uncommitted changes.
When `aidrian` is not on your PATH, run it from the folder that holds the `aidrian-knowledge` the start hook names.
