# Merge strategy

Read in step 0, once the run's choices are set, to pick the strategy step 2 merges with, and to learn whether the head branch must stay.

Read the allowed strategies with `gh repo view <owner>/<repo> --json squashMergeAllowed,mergeCommitAllowed,rebaseMergeAllowed`.
Stop when the chosen strategy is not allowed. With none chosen, or a null `strategy`, use the one allowed strategy,
or with several, `squash`, then `merge`, then `rebase`.

## When the branch must stay

The auto-merge JSON's `keepBranch`, there only when it applies, says why the head branch must not be deleted: an open pull
request is based on it, which GitHub can close when its base branch goes, the read that would tell failed, or it is in a fork.
Then merge without `--delete-branch`, whatever the team or the Human chose, and report the branch kept with that reason, as data.
Never move the other pull request to another base: it may be someone else's work. Name it in the report instead.

One can be opened while the checks run, so step 2 reads it again before each attempt of a run that deletes the branch. In the Human's
run that read counts for `keepBranch` alone; when it exits 3, keep the branch and say why.
Once any run of the command gave `keepBranch`, the branch stays, also when a later one does not: that never stops the merge.
