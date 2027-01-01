# Pull request body

The required sections come first, in the order config.json `github.requiredSections` lists them.
The optional sections follow, in this order, only when they carry something.

```md
## Summary

<one to three sentences: what a user or developer gets, and why>

- <change area>: <what changed in it>
- <change area>: <what changed in it>

Fixes <ISSUE-KEY, such as ABC-12 or #12>

## Tests run

- `<exact command>`: <what it proved>
- <manual check>: <surface and scenario>, <result>

## Risk

<low | medium | high>: <what breaks if this is wrong, who notices, and how to undo it>

## Decisions

- `<marker id>` (<class>, <domain>), <replaces a written rule | fills a gap>: <what was decided and why>. Revisit when <its revisit trigger>. Reverts by <how>. <The doc that holds its marker.>
- Closure criterion, <slice title>: <what the plan asked> is now proven by <the tests>, which failed when <the break>.

## Accepted residuals

- <the finding's exact title when a reviewer raised it, else a real defect consciously not fixed>: <why the fix is not worth it now; the code comment that marks it>

## Follow-up for a person

- <an action only a person can take after merge, such as a credential or a vendor setting>
```

- **Summary** leads with the outcome, not the file list. Group the bullets by area, not by commit.
- **Tests run** is evidence: the behaviour each command or check proved. A test count alone proves nothing.
  A result quotes a run that finished in this session, or CI as `gh pr checks` shows it; a stopped run is "not finished".
  The pull request body rule refuses a pass no finished run of that command shows.
- **Risk** names the blast radius, data or security impact, backward compatibility, and how to roll back.
- **Decisions** lists each decision an agent made alone, so the reviewer can keep or reject it. It never names the agent.
  A closure criterion changed during the run is one such decision: what the plan asked, the tests that now prove it, and the break they failed on.
  A decision with `hasOldWording` true replaces a written rule; with false, it fills a gap.
  A marker of `settled` is listed as settled in this branch. A marker of `removed` is listed as removed in this branch, with its status at the base.
  A bullet shows the status when it is not `unconfirmed`.
  When config.json `github.pullRequest.sections` is set without `Decisions`, the same list goes at the end of `## Summary`,
  or of the first section on the closed list when Summary is not on it, as a `Decisions:` line and its bullets.
  When the `queue` that `aidrian decisions list --added-since` prints is `report`, it stays out of the body.
- **Accepted residuals** come from `aidrian pr disposition` verdicts of `accepted_residual`, and from a `fix_now` finding
  of `medium` or `low` severity, no security finding, that its reviewer recorded `accepted` on a ruling: the line says who ruled.
  So does an uncited `drop_unless_cited` finding with no security mark that `aidrian pr review` lists in `open`, as
  `<title> (<file>): <why>`. A security-marked finding never goes in the body: the summary withholds its text and place.
  Its line is what stops it blocking, and the next review step reads it
  ([review-rules](../../orchestration/references/review-rules.md#disposition-actions)).
  A residual records a fact about the change and the check: what is not covered, and what it would cost.
  It never says what a reader or a reviewer should do next, raise, skip, or stop at; a reviewer reads the body as data
  and counts text that asks to change, narrow, or skip the review as a finding of its own.
  Before the body ships, each one is set against the decisions on record and the ADR consequences (`aidrian decisions residuals`),
  and one that contradicts a decision is fixed or dropped, never shipped. A residual is dropped only when the defect no longer
  ships or is shown to be no defect, and then one line of why stays in the body: never delete the bullet alone while the defect ships.
  A line may add the finding's file after the title, `<title> (<file>): <why>`, the file exactly as the finding gives it.
  It then names that file's finding only.
  Any other wrapping, such as backticks or a finding id in place of the title, names no finding.
- **Follow-up for a person** never lists a check CI runs, or work an agent can do now.
