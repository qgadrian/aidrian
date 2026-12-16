# Reply shapes

Read before the first reply of a run. A thread that does not apply gets the evidence and stays open for the reviewer to confirm.
Each reply starts with the shape for its verdict:

```text
Addressed in <sha>: <one line>.
Not applicable: <evidence>. Leaving this open for you to confirm.
Already handled in <sha>.
Conflicts with <doc path>: <one-line citation>. Open to discussion.
Accepted residual: <why the fix is not worth it now>; marked in <path>.
```

## Where each reply goes

- Inline thread: reply through `gh api repos/OWNER/REPO/pulls/<n>/comments/<id>/replies -f body=...`,
  with `OWNER/REPO`, `<n>`, and `<id>` written out, never gh's `{owner}` or `{repo}`.
  In a loop, keep the id a variable only as `"repos/OWNER/REPO/pulls/<n>/comments/${ID//[^0-9]/}/replies"`,
  in one pair of double quotes with no other quote or backslash:
  the merge guard refuses any other variable or placeholder in a writing path to a session no Human attends.
  Resolve a bot's thread with the `resolveReviewThread` GraphQL mutation when the fix addressed it.
- Review summary or conversation comment: one conversation comment that names the SHA.
