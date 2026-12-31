# Reconcile and publish

Read this file when the first agent returns. Start merging once every agent of the round has returned.

## 1. Merge

- The same file, overlapping lines, and the same root cause make one finding.
  Keep the axes of the agent whose area it is, and name both agents in `specialist`.
- Two agents who disagree about the same behaviour at the same place make one finding with status `disputed`,
  both positions in `summary`. Put it to the user; in an unattended run, park it as a Decision for the Human, never fixed,
  as the `orchestration` skill's `references/review-rules.md` says. Never pick a side or average them.
- Decide `pre_existing` by behaviour, never by location. A failure in code the pull request did not change is still introduced here
  when the pull request's new caller or new input triggers it: it stays `open`, and its summary names that caller.
  Set `pre_existing` only when the same failure happens at `base_sha`: it is reported, and fixed in a later change.
  With config.json `review.fixSmallGaps` true, such a finding whose cost is `trivial` stays `open` instead, and the table gives its disposition.
  When the agent's words do not settle which, ask that agent once, and keep the finding `open` until it answers.
- Only `security-engineer` may drop or downgrade a security finding.
- On a re-review, a finding its agent confirms fixed becomes `resolved`, and one it finds still there goes back to `open`.
  A new finding that matches an open one by file and summary is that finding, not a new one.

## 2. Verdicts

For each new finding:

```bash
aidrian pr disposition --severity <s> --likelihood <l> --affects <a> [--cost <c>] [--cites <doc>#<section>]
```

Pass each flag as its own word. Pass the agent's `cites` as `--cites`, and store it in the finding's `cites`,
only when it names a written project rule or documented anti-pattern that the code breaks.
Store its `disposition`, never a value of your own: the table behind it does the weighing, and `--vocab` defines each word.

## 3. Order

Sort so the first row is the first thing to fix: by disposition (`fix_now`, `accepted_residual`, `drop_unless_cited`, `acceptable_as_is`),
then severity (critical to low), then likelihood (routine to contrived).

## 4. Manifest

Write the round as `references/manifest.md` says: new findings with status `open` (or `follow_up`, on a later round, as the skill's step 2 says) and the next free ids,
the changed statuses, `round` raised by one, and this round's `head_sha` and `base_sha`.
Then run `aidrian pr disposition --manifest <file>`: exit 1 lists each finding whose `disposition` its axes do not give.
Write the first of its `expected` values; an empty `expected`, or axes that are wrong, means asking the agent for its axes again.
Each `status_drift` entry is a trivial finding set `pre_existing` under `review.fixSmallGaps`: set its status to `expected`, `open`.
Run it again until it exits 0.

## 5. Report

This skill posts nothing on the pull request. The comment a reader looks at there is the summary comment that
`aidrian pr review` writes and updates when config.json `review.record` is `"comment"`: each pass's counts, and, with
`review.publish.summary` `"findings"`, each finding's id, location, severity, disposition, and outcome. It never posts
finding text, so the summaries stay in the manifest and in this report. With `review.record` `"local"`, nothing is posted.

When the manifest holds a `comment_id`, an earlier release of this skill posted that comment. Delete it once, so the pull
request carries one summary: `gh api -X DELETE repos/OWNER/REPO/issues/comments/<id>`, the owner and repository written
out, since the merge guard refuses gh's `{owner}` or `{repo}` in a writing path to a session no Human attends.
Then set `comment_id` to `null`.
A failed delete leaves the comment: say so, and keep the id.

Write the round's report for chat:

```md
## Review, round <r>, head <head_sha, 7>

**Verdict: <verdict line>**

| # | Verdict | Severity | Likelihood | Affects | Location | Finding | Agent |
| --- | --- | --- | --- | --- | --- | --- | --- |
| F3 | fix_now | high | routine | users | `src/cart.js:42` | <summary> | code-reviewer |

**Accepted residuals:** <id, location, and in one line why a fix is not worth it now>, each.
**Disputed, needs a decision:** <id and both positions>, each.
**Not introduced here:** <id and summary>, each.
**Resolved since the last round:** <ids>.

Reviewed by <agents>. Regression check clean on <n> files. Not reviewed: <each left-out file and why>.
Review bot: <login>, not in this round; the pr-review-loop skill with --await-codex owns its pass.
```

- The `Review bot:` line stands whenever SKILL.md step 4 names a bot, and only then: in every round's report, a round
  SKILL.md step 2 reports or reuses for the same head included, with step 4's ending when the branch changes `github.reviewer`.

- The table lists `fix_now` findings whose status is `open` or `blocked`.
- A low finding that cites a project rule is `fix_now`, in the table. Open `drop_unless_cited` and `acceptable_as_is`
  findings are counted in one line under the table, not listed.
- Leave out each bold line that would be empty.
- The verdict line: `changes needed, <a> to fix now` while the table has a row;
  `decision needed, <d> disputed` while a disputed one exists (both parts when both hold); otherwise `no blocking findings`.
  From round 2, start it with "<r> resolved, <o> still open, <n> new."

## 6. Close

The review is `done` only when:

- every agent of the plan returned, and each modified, renamed, or removed file it had has a finding or a clean line;
- every gate ran: a `security-engineer` verdict on its files, and a `product-manager` `sign_off` for each critical flow;
- every disputed finding was put to the user, or parked in an unattended run;
- the manifest holds this round.

Otherwise report `needs_input` while a dispute waits, or `blocked` with the step that failed and how to resume.

Report in chat: the scope, the plan with the reason for each agent, the round's report, the manifest path,
that the pull request's summary comment is the one to read there, and the next step:
the `pr-review-fix` skill fixes the `fix_now` findings, and running this skill again confirms them.
