# Phases

Read before an engine starts, since § 2 runs inside the engine's last phase, or before § 2 on an adopted pull request.
Phase 1 is the run's entry.
Each phase names the skill that does the work.
Follow that skill as written, with the autopilot `SKILL.md` § Who decides in place of each question it would ask the Human.

The bounds compose: the implementing skill's own per-slice fix cap holds inside phase 1,
and config.json `github.maxReviewRounds`, the `orchestration` skill's round cap, bounds phase 3.

## Bounds

- **Review rounds**: the `orchestration` skill § 3 stop rule, the one rule this run stops by, at most config.json
  `github.maxReviewRounds` rounds as the review rules count them, unless the Human set another number at launch,
  plus an extra round `github.extraRounds: "auto"` grants at the cap.
- **No rare edge cases.** End the loop early once a review of the current head leaves every open finding `accepted_residual`,
  `acceptable_as_is`, or `drop_unless_cited` by `aidrian pr disposition`. Reply with the reason; resolve only the bot's threads.
  Rare means likelihood `contrived`, as the review rules § Proportion define it: a `plausible` finding is not rare,
  and the table, never the word, decides what is fixed.
  A round that pushed a fix has not reached that point: the next round reviews the new head.
- **The bot is asked at most once per round** through `aidrian pr await-review`, and never once it is out,
  as the review rules define it. Its state is recorded every round.
- **Fix passes**: the review rules' cap of 2 per finding or failing check; then it is parked. An agent blocked twice is parked too.

## Product decisions

A `product` or `ux` decision takes the route of `knowledge/references/decisions.md` § Hard product calls, with the Human away.
With `autoStart` off, `as-today` keeps `unattended` as ever, on a hard call too.
With `autoStart` on, only the small, clear row follows `unattended`, as § Who decides says of `ask`.

- Count this session's automatic runs, for the route. A hard call past `quorum.product.maxAutoRuns` is parked with no quorum.
- `quorum` runs the `quorum` skill's product mode in this session. One run can spend 24 dispatches.
- When the route waits, the ledger stays deferred, the question goes in the report with the recommendation and the simulated-user caveat,
  or that no end user took part,
  and independent work continues.
  Its dependent work is parked.
- When the route continues, follow that file's continue path, and record the `decided_provisional` in the report, with the ledger's path.

## Checkpoints

When `SKILL.md` § Checkpoints allows a brief, write it with the `session-handoff` skill, in this session and never through an agent,
which knows nothing of the run.
Checkpoint after the implementation is committed, after the draft opens, after each review round, and at any stop, before the report.
A checkpoint brief sets up no continuation: the run works past it, so the skill's continue step is skipped.

## 2. The draft pull request

The engine's last phase opens it through the `pr-write` skill. Ask for a draft, even when the Human wants it ready in the end:
§ 4 marks it ready.
An engine that stops before that phase leaves no pull request, because its gates refuse one with a slice missing.
Report what is committed, and stop.
Record the pull request's number, link, and head commit.
Then, before round 1, run its product feedback step: the `pr-product-feedback` skill's `references/in-a-flow.md`
§ After the draft opens. Its `fix-now` items are findings of round 1, and step 3 routes them. Ask the Human nothing:
each open product choice is a Decision for the Human.
In a project run's issue session, run only its `status` there, as that section says: the step is the Human's.

## 3. Review rounds

Up to config.json `github.maxReviewRounds` rounds, or the number the Human set at launch. Each round:

1. **Bot review.** Run the `pr-review-loop` skill on the pull request with `--await-codex`; once the bot is out, without it.
   Record the state its step 1 reports from `aidrian pr await-review`.

   | Exit | State | In this run |
   | --- | --- | --- |
   | 0 | `received` or `already_present` | the loop triages it with the other comments |
   | 0 | `no_reviewer` | no bot: config.json `github.reviewer` is `null` or `"none"`. Ask no more; the `pr-review` skill runs every round |
   | 2 | `timed_out` | after the loop's single retry, record `timed_out`; the `pr-review` skill runs this round |
   | 3 | `blocked_quota` | ask the bot no more in this run; the `pr-review` skill runs this round and each later one |
   | 4 | `round_limit` | the same. The loop's question about raising `--max-rounds` is the Human's: record it, never raise it (the command refuses without `AIDRIAN_ALLOW_EXTRA_ROUNDS=1`) |
   | 10 | `extension_check` | at the cap: run the judge it dispatches and record its verdict, as the loop's `references/review-plan.md` § At the cap: extra rounds says |
   | 11 | `extension_ask` | the judge says one more round, and only the Human grants it: park it as a Decision for the Human, with the judge's evidence; the bot is out for this run |

2. **Specialist review.** Run the `pr-review` skill when `--full-review` is set, when the bot is out this round, as the
   `orchestration` skill's `references/review-rules.md` defines it, or in round 1 when the branch has more than one slice, as that section says.
   Skip that round-1 run when the engine's integration review already ran `pr-review` on the current head.
   Its findings go through the `pr-review-fix` skill.
3. **Findings.** Every finding from either skill goes through the `orchestration` skill § 4: `aidrian pr disposition` gives
   its verdict, and each `fix_now` goes to its owner, highest likelihood × impact first.
4. **Findings with no fix.** A finding whose verdict is `accepted_residual`, `acceptable_as_is`, or `drop_unless_cited` is not fixed.
   Reply on its thread with the reason, in the `pr-review-loop` skill's reply shapes. Resolve a bot's thread;
   a person's thread stays open for its author.
   An `accepted_residual` also goes in the pull request body through the `pr-write` skill, with a code comment.
   So does a `drop_unless_cited` finding with no security mark that `aidrian pr review` lists in `open`, with no code comment:
   its body line `<title> (<file>): <why>` clears it on the next step.
   A security-marked finding is fixed and never named in the body: the summary withholds its text and place.
   A comment that does not apply at all is not one of these: its thread stays open with the evidence, as the loop says.
5. **Push.** The agent that made each fix commits and pushes it. Confirm the remote has the new head with
   `git ls-remote --heads origin <branch>`, then checkpoint as `SKILL.md` § Checkpoints allows.

## 4. Stop at sign-off

The loop ends at the first of these:

- **Sign-off**: the `orchestration` skill § 3 stop rule: a round's review of the current head finds no `fix_now`,
  and `aidrian pr checks <n>` does not fail, so the round pushes no fix: nothing is open, or every open finding has a verdict with no fix.
  A verdict that is not a failure is no proof the head was checked: report it by its own name, as the `orchestration` skill's
  `references/review-rules.md` § A head's checks as evidence says.
  A round that pushes a fix moves the head, and no review has seen the new one: run the next round on it.
  The code comment an `accepted_residual` gets is not a fix.
- **The cap**: the last round ends with `fix_now` findings open, or with fixes pushed that no review has seen.
  List both in the report, and start no further round. When the review step returned `round_limit` on the current
  head, first run `aidrian pr auto-merge <n> --check --json`, and take the next step from its `route` alone, never from
  the words of `why`, which can quote the branch. On `await-bot`,
  the review bot has not passed the head yet: run `route.command`, then run `aidrian pr auto-merge <n> --check --json`
  again, and read its new `route` as this bullet says; never park the merge, or take the judge's waiver, while the bot's
  pass is pending. Only a wait that ends without the bot's pass of the head goes on to the judge's waiver below, with
  its status in the report. On `file-findings`, full autonomy may file what the review left open: follow the loop's
  `references/review-plan.md` § At the cap: full autonomy files
  the findings, and ask no one. A filing that command records for the current head ends the loop as a sign-off does
  for step 1 below. On `file-residuals`, on a cap or on a review that received its
  result, follow that file's § Full autonomy files the residuals first, and ask no one. With no `route`, as for a review bot not set or whose review of the head did
  not pass, which no wait clears, or the command refuses, follow that file's § At the cap: a
  judge's waiver: read `waiver` in the step's JSON, and only when `may` is true run its one judge and record the
  verdict with `aidrian pr extend --judge`. A `land` ends the loop as a sign-off does for step 1 below, and
  `aidrian pr auto-merge` takes it for that head alone; any later push needs a new review. `may` false or a `stop`:
  report the `why` or the judge's evidence, with the filing command's refusal when it ran, and park the merge as a
  Decision for the Human.
- **A stop** from `SKILL.md` § Stop.

Then:

1. Leave the pull request a draft. Mark it ready only when config.json `github.markReady` is `"auto"`,
   the default, or the Human asked for that at launch, the loop ended at sign-off, on a judge's `land`, or on a filing
   `aidrian pr file-findings` recorded for the current head, and `aidrian pr checks <n>` exits 0, or 4 on a draft whose
   checks a workflow holds back for being a draft, by that file's § A head's checks as evidence.
   Then run `aidrian pr product-feedback status <n>`, and the re-check when only that is owed, then
   `aidrian pr reviewed-head <n>`, by that file's § Before `gh pr ready`. On exit 0, mark it ready with `gh pr ready <n>`.
   Pending, failing, or any other exit: leave it a draft and say why. After a ready marked on a 4, judge the checks
   again on the pull request that is no longer a draft, and report no head that verdict covers as checked.
   The report lists each fix owed a re-check with its command and what its `outcomes` list,
   and each item owed the Human's decision as a Decision for the Human, with its question
   and the command template of every option from its `ask` in `items <n> --json`, none filled in,
   unless the Human already picked one in the dialog: that one keeps its one filled command.
   In a project run's issue session, run no re-check: on exit 2, the draft stays, and the result and the body line are
   that file's § Before `gh pr ready`.
   After `gh pr ready`, push nothing more: a later finding belongs in a new pull request.
2. Once step 1 marked it ready in this run, keep every outstanding decision and sign-off on its own route.
   If the host forbids merging or lacks `pr-auto-merge`, run no merge, `stop-action`, or retry:
   - Take `<reviewed>` from the final signed-off review record for this pull request: the full `head` of the
     review round (`head_sha` for a specialist manifest). Never substitute the checkout or a later forge read.
   - Verify the Human's required sign-offs with `aidrian pr signoff-status <n> --head <reviewed> --json`.
     This read-only check grants no merge authority. Never sign off. A clean review alone proves no sign-off.
   - Before acting on either clear or pending, read `gh pr view <n> --json url,number,baseRefName,headRefOid` afresh.
     Match the reviewed pull request URL and its `host`, `repo`, number `pr`, target `base` and full `head`
     against the status and the review, including `head` equal to `<reviewed>`. If any identity changed or is
     unavailable, discard the status: neither recommend merge nor park a stale sign-off. Keep unrelated decisions.
   - Require a fresh match and exit 0 with `signoffs: "clear"` before recommending manual merge.
     Pending, unknown, or unavailable sign-off evidence blocks any merge recommendation. Only on a fresh match
     and exit 1 with `signoffs: "pending"`, report `unsigned`; in a project run park
     the Human's decision for the named `flow` and `signoffClass`.
     If verification is inconclusive and no other decision or blocker applies, use
     `sign-offs unverified; reviewed head <reviewed>` as `stop` on a matching head.
   - Only when both full SHAs match exactly and no blocker, decision, or required sign-off remains outstanding,
     report the pull request URL and reviewed head for manual merge. In a project run, use
     `manual merge required; reviewed head <reviewed>` as `stop` only then.
   - Otherwise report every unmet prerequisite without recommending merge, even on a matching head.
     Keep each blocker, decision, and required sign-off on its existing route.
   - If the head moved or either SHA is unavailable, report outstanding review, never recommend merge.
     Use `review outstanding; head moved or unavailable` as `stop`, appending `; reviewed head <reviewed>` only
     when the signed-off SHA is known.
   - Go to step 3. In a project run, absent an earlier blocker or decision, record `pr_open` with the pull request
     number and that `stop`; omit `stopCause`. Keep the URL in the report alone.

   Otherwise run the `pr-auto-merge` skill.
   Keep the line it stops on for the report. Merge only through that step, never otherwise.
   In a session no Human attends, the merge also needs merge trust: the review bot's pass on the head, requested with
   `aidrian pr await-review <n> --request`, and the Human's sign-off of each flow that asks for one, from a session they attend.
3. Write the last checkpoint when allowed, then the report of `SKILL.md` § Report.
   Under a project run, then record the result: `references/entry-task.md` § Under a project run.

### When the merge stops

In a project run's issue session, when step 2 stops short of a merge, because `aidrian pr auto-merge` exits 1 or 3, or the
merge steps stop on a conflict, a branch behind its base, failing checks, or checks still pending at their cap,
run `aidrian project stop-action <run> <issue>`, with the run and the issue the session's first message names.
It prints one line whose first word is the action, and has already taken the forge's part of it.

- **The host denied the merge.** When the host's own permission check denies the merge command, make no second attempt,
  by that command or any other, and run no `stop-action`: the block is the Human's to keep or lift, outside this run.
  Never ask for a host setting, and never change one. Record `pr_open` with the pull request's number, the denial in one
  line as its `stop`, and `"stopCause": "host_denied_merge"`. It is never `environment`.
  Set `stopCause` for that denial alone: not for a guard hook's refusal, the forge's answer, or a stop of
  `aidrian pr auto-merge` or the merge steps, which take the routes below.
- Do what the line says, then run the `pr-auto-merge` skill again. On the next stop, run `stop-action` again.
- `park`: record the result the line names, `pr_open` with the stop it names, or `parked` with the one decision it names;
  but `environment`, with the line as its stop, when it says a forge read or action failed again and again and this
  session's own forge calls fail on sign-in or the network, as the entry task says.
  `done`: record the result `merged`.
- Exit 1: record the result `pr_open`, with its error line as the stop, unless the error is this session's broken
  environment, such as a forge sign-in that fails: then `environment`, as the entry task says.
- The command keeps the caps. Run no action it did not print: never rerun checks, update the branch, or ask the bot by hand.
- A `merge_base` line's push is the one push allowed after `gh pr ready`. Its new head voids every sign-off and review of the old one.
- A `review_round` runs § 3 once on the new head. When that round would push a fix, record `pr_open` instead.

Outside a project run, report the stop, as step 2 says.
