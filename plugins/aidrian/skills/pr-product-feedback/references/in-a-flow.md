# Product feedback in a flow

The steps a flow runs when it opens a draft or marks one ready: `pr-review-loop`, `orchestration`, `autopilot`, and
`pr-merge-when-green`. `<n>` is the pull request's number. With product feedback off, the default, `status` exits 0, says
why, and nothing else runs. `status --json` gives `state`, `reason`, and `owed`: each owed item's id, title, kind, source, state,
the command that answers it, and what that command's placeholder takes: a choice's `decisions`, each with the value it
`needs`, and a fix's re-check `outcomes`. A fix owed a re-check also gives `accepted`, the answer that accepts its
finding unfixed, with the reason that answer needs.

## After the draft opens

Once per pull request, after the draft opens and before the first bot round, so product fixes go through code review
like any other change:

```bash
aidrian pr product-feedback status <n> --json   # 0 clear, 2 owed, 3 error
```

- Exit 0: go on.
- Exit 2 with `reason` `not_run` or `stale_read`: run the `pr-product-feedback` skill on `<n>`, then answer what it found, as below.
- Exit 2 with `reason` `unanswered`: an earlier run left items unanswered. Do not go on: answer them, as below.
- Exit 2 with any other `reason`: go on. Nothing is re-checked here, mid-round: the ready step owns the re-check.
- Exit 3: report its line and go on. The ready step leaves the draft.

In a project run's issue session, follow § In a project run's issue session instead, here and before `gh pr ready`.

After the skill runs, run `status <n> --json` again; on `unanswered`, use the output already in hand. Answer each
`unanswered` item with the command it prints in `owed`:
each `defect` with `fix-now`, and each `minor` with `defer` and a `--reason`, or as a question to the Human.
A `choice` is the Human's, as § Before `gh pr ready` says. An item that goes to the Human goes with its `ask` from
`items <n> --json`: its question and the command template of every option, unless the Human already picked one in
the dialog, which keeps its one filled command. `owed` has one generic command and no
question, so it is never what the Human is handed for a decision. Then route each `fix-now` item to its owner as any other
finding, by the `orchestration` skill's § 4, and push the fix with the next round.

When `status --json` gives `decided_by` `product-manager`, the team lets the product manager settle what is the Human's
otherwise (`review.productFeedback.decidedBy`): ask the Human nothing. Dispatch `product-manager` with each `unanswered`
item's id, title, and kind, asking for its verdict judged against the project's definition docs: a defect `fix-now`, a
minor item `defer` with a reason, and a choice the decision it recommends, with the value that decision `needs`.
Record each verdict with the item's command and `--by product-manager`, never `--by human`, then route the fixes as above.

`pr-review-loop` run as a step of another skill leaves this to its caller.

## Before `gh pr ready`

1. Run `aidrian pr product-feedback status <n> --json`. Exit 0: go to step 5.
2. Exit 2 with `reason` `not_rechecked`, so only fixes not re-checked are owed: run the `pr-product-feedback` skill on
   `<n>` with no `--full`. That is its re-check run: it walks only the fixed items and records each as confirmed or
   reopened. Then run `status` again, and go to step 5 only on exit 0.
3. Exit 2 with `reason` `stale_read`: the read a project run's session handed over is of an earlier diff. Run the skill
   on `<n>` and answer what it found, as § After the draft opens says, then `status` again.
4. Any other non-zero exit, or reopened after the re-check: leave the draft. Report what is owed, each item by its
   title: a fix owed a re-check with its command and what its `outcomes` list, and an item owed the Human's decision
   with its `ask` from `items <n> --json`, every option's command template, or the one filled command of an option
   already picked in the dialog, as below: the same end as an open product choice.
   A fix re-checked `reopened` is owed a re-check again, so another re-check is the way on only while the fix is still
   coming: a finding that is real and deliberately not being fixed in this pull request is accepted unfixed instead,
   with the item's `accepted` command as `status` prints it, `answer <PR URL> <id> defer --by <human or product-manager> --reason '<why>'`,
   its placeholder filled with the reason as [post-and-ask.md](post-and-ask.md) says, such as `--reason='- revisit after launch'`.
   That reason is the record of it, and the comment prints it. Never `confirmed`, which would say a fix holds that
   nobody made. Where the acceptance is the Human's, report it as a decision for them, with that command, and leave
   the draft: no session records it for them. On `human_answer` `own-shell` with the Human present, ask for that
   acceptance first, then hand the `accepted` command filled with their reason, for their own shell in this same project checkout.
5. Last, once the feedback is clear, run `aidrian pr reviewed-head <n>`, the coverage check. Green checks say nothing of
   whether the review covered this head, and ready says it did. A fix the steps above pushed moves the head, so this
   step always comes after them. Exit 0: the review record certifies this head, so mark it ready as the flow says.
   Exit 2: no review covered this head, so run a review round on it, then this section again from step 1.
   Exit 3: it stays a draft; report the line.

A product choice is the Human's, unless `decided_by` is `product-manager`, as § After the draft opens says.
`status --json` says where that decision can be recorded from, as `human_answer`, so no session has to guess:

- `session`: the answer rule can read a verified question answer here. With the Human present, ask in the host's
  question dialog (such as `AskUserQuestion`), as the `pr-product-feedback` skill's step 5 says.
- `own-shell`: this host writes no answer that rule can read, and the CLI refuses `--by human` from every session here,
  whatever question was asked and whatever the Human picked. Asking it again records nothing either. With the Human
  present, ask each decision first all the same, in the host's question dialog: asking is allowed here, and only
  recording is the Human's own shell's. Then hand one filled command per item for their own shell, run from this same
  project checkout, whose remotes and state the command reads, as the skill's `references/post-and-ask.md` says, and
  leave the draft until they run them; with no dialog or no Human, as below. Leave limited posting there too, even in an attended run.

In an unattended run, ask nothing: the draft stays a draft, and the report lists each question from the item's `ask`
in `items <n> --json`, with the command template of every option it offers, none filled in, and each decision with the value it `needs`, as a decision
for the Human, as the skill's `references/post-and-ask.md` says. When `reason` is `opted_out`, say in the report that this machine opted out.

In a project run's issue session, mark it ready only on exit 0, by § In a project run's issue session.

Never mark a draft ready while `status` says owed: answer the item, or leave the draft. That is this step's rule, and the
session keeps it. Where the ready hold runs, a hook refuses the call as well, and where it does not, this rule is all there
is: docs/hooks.md § Where the ready hold is verified says which hosts and projects it covers. So a `gh pr ready` that goes
through proves nothing, and testing the hold is never the way to find out what is owed: `status` already said.

## In a project run's issue session

A project run's issue session runs the product-manager read alone and hands what it found to the run's gate, which
records it outside the session's sandbox. The session never writes the record, walks personas, posts, or answers with
`--by human`. `<n>` is the pull request's number. In such a session, this section replaces the two above. Ask the Human nothing.

`status --json` gives `decided_by`: `product-manager` when the team lets the product manager settle items
(`review.productFeedback.decidedBy`), else `human`. Only then does the gate keep a verdict or a re-check.

### Once the draft is open

Run `aidrian pr product-feedback status <n> --json` once, before the first bot round.

- Exit 0: go on.
- Exit 2 with `reason` `not_run` or `stale_read`: hand over the read, as below.
- Exit 2 with any other `reason`: keep the line for the report, and go on.
- Exit 3: report the line and go on.

This step never ends the issue `environment` or `failed`.

#### Hand over the read

1. `aidrian pr product-feedback diff <n>` writes the diff in the attempt's drop folder and prints its path, `<diff>`
   below. Its first line says what it is of; the diff follows. Leave the file as it is, and give `record` that path as
   printed: it refuses an edited, renamed, or copied file, and any other spelling of the path.
2. Dispatch `product-manager` on `<diff>` with the `pr-product-feedback` skill's step 2 brief, with no persona report, and give
   each item a kind as that step says: `choice`, `minor`, or `defect`. With `decided_by` `product-manager`, the brief
   also says: "For each item, give your verdict, judged against the project's definition docs: a defect `fix-now`; a
   minor item `defer`, with a reason; a choice the decision you recommend, with what it needs: `issue` or `duplicate`
   with an issue key or URL, `drop` with a reason, `documented` with a doc and section, `fix-now`, or `defer` with a reason."
   With a fix already pushed for an item whose `source` is `product-manager` and `decision` is `fix-now` in `items <n> --json`,
   one an earlier read confirmed included, since each read replaces every re-check of the one before,
   the brief also lists its id and title, and says: "For each of these, say whether the fix holds in this diff,
   `confirmed` or `reopened`, and do not list it again as a gap." No `persona` item: its fix is the Human's to re-check.
3. Write `<state>/tmp/<issue key>-product-feedback-items.json`, a JSON list of
   `{ "source": "product-manager", "title": "<title>", "kind": "<kind>", "verdict": { "decision": "<decision>", "reason": "<why>" } }`,
   with `issue`, `url`, or `doc` in the verdict when its decision needs one, and no verdict when the opt-in is off.
   With re-checks, the file is `{ "items": [<as above>], "rechecks": [{ "id": "<id>", "outcome": "<outcome>" }] }`.
   Run `aidrian pr product-feedback record <n> --diff <diff> --items <that file>`.
   With no item, only after the read ran: the same with `--none-found --read-by product-manager`, and `--items` only for re-checks.

`record` hands the read over in the drop folder, then waits up to two minutes while the run's gate takes it in.
Exit 0: the gate recorded it. Exit 3 because the head moved or the base branch changed: start again from step 1, once.
Exit 3 because the hand-over would be too large: shorten its reasons and titles, and run `record` again.
Any other exit 3: report the line and go on; never write the record any other way.
The gate keeps each item's title and kind, and with the opt-in each verdict, as the product manager's.
Then run `status <n> --json` again, and route each `not_rechecked` item, a defect's `fix-now`, to its owner as any
other finding, by the `orchestration` skill's § 4, and push the fix with the next round.

### Before marking it ready

1. Run `status <n> --json`. Exit 0: go to step 5.
2. Exit 2 with `reason` `stale_read` or `not_run`; or `not_rechecked` with `decided_by` `product-manager`, an owed item whose
   `source` is `product-manager`, and its fix pushed: hand over the read again, as § Hand over the read says, with the
   re-checks. Then run `status` again, and go to step 5 only on exit 0.
   A read, its verdicts, and its re-checks count only for the head and the base branch they were handed over for. After
   any later push, a merge of the base included, run this section again, from step 1, before the ready mark or the merge.
3. Any other exit 2, a `persona` fix still owed included, or a fix reopened: leave the draft, and record the result `pr_open` with the stop
   (accepting a fix's finding unfixed is an answer, which an issue session never gives: it is the Human's, through the skill)
   "product feedback is owed on #<n>, which an issue session cannot answer: the Human runs pr-product-feedback on it, then marks it ready".
   The report lists it under Decisions for the Human: run the `pr-product-feedback` skill on `<n>` in a session they
   attend, then `gh pr ready <n>`. The pull request body gets one plain line, through `pr-write`:
   "Product feedback: owed, for the Human, before this leaves draft", with no local path or state folder.
4. Exit 3: leave the draft and report the line.
5. Last, once the feedback is clear, run `aidrian pr reviewed-head <n>`, the coverage check of § Before `gh pr ready`
   step 5. Exit 0: mark it ready. Exit 2: run the issue's review round on this head, then this section again from step 1.
   Exit 3: leave the draft and report the line.

`answer`, `recheck`, and `post` exit 3 in an issue session, and say so: never work around that.
Never mark it ready while `status` says owed, whatever a ready call does here: record the stop instead, as step 3 says.
