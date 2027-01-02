# Review rules

The rules the `pr-review-loop`, `pr-review-fix`, and `autopilot` skills share;
`issue-implement` and `plan-implement` cite § A closure criterion proven elsewhere. Each links here; none keeps a copy.

## Branch preflight

Before triage or any fix on a pull request's branch:

1. Work in the pull request's worktree, on its branch, never on the default branch.
   `git status --porcelain` must be clean or hold only this pull request's work; ask about anything else.
2. `git fetch origin`. When `git status -sb` says the branch has diverged from its remote, it was rewritten upstream:
   ask before anything else.
3. Whoever makes a fix starts with `git pull --ff-only`. Until then the checkout can be behind,
   so triage and search read the fetched head `@{u}`, never the working tree: `git show @{u}:<path>`, `git grep <pattern> @{u}`.

## A writer in a worktree

A **writer** is any agent whose work puts bytes in a checkout. That is settled by what the agent runs, never by what
its dispatch is called: a reviewer is a writer for the whole of its pass whenever its verification runs a mutation, a
proof script, a formatter, a generator, a build, or a test that writes outside a disposable folder. "Read-only" in a
review brief means the agent files no finding by editing the branch and commits nothing; it does not mean the
verification it was asked for leaves the tree untouched. Review is read-only in what it decides, not always in what it
runs.

- **One writer at a time in one worktree**, a verifying reviewer counted as one. Two writers in a worktree have no
  order between a write of one and a read, write, or restore of the other: a mutation run restores its target and takes
  the other's live edit with it, and the dirty guard that would have caught it read the tree before that edit arrived.
- Review passes run in parallel only while every one of them stays read-only in what it runs. A pass that needs to
  verify by writing waits for the worktree, gets a worktree of its own from `aidrian worktree new` at the reviewed
  head, or hands that run back with what it needs run, as its agent instructions say.
- The same holds the other way: start no review pass that verifies by writing in a worktree where a fix round is live,
  and start no fix round in one where such a pass is running. Ask the owner, or wait for the result, as § A review
  round says.
- A reviewer that finds the tree changed under its own run reports what it read as not run, with the reason: a check
  whose tree moved mid-run judged a tree nobody will see again.

## A head's checks as evidence

`aidrian pr checks <n>` gives one verdict for the head it names, and no verdict but exit 0 lets a step go on:

| Exit | Verdict | What it says |
| --- | --- | --- |
| 0 | `ready` | No row is unfinished, failed, or skipped where no rule allows it, and on a draft every row an entry of config.json `github.requiredChecks` names ran and passed. |
| 0 | `unchecked` | The forge reports no check for this head, and config.json `github.checks` is `"none"`: this repository runs its checks elsewhere, such as a pre-push hook. Nothing on the forge holds the head up, and nothing there proves it either, so the evidence is that run. |
| 1 | `failing` | A check failed, or skipped where no rule allows it. |
| 2 | `pending` | A check has not finished, or a required one has not reported yet. |
| 4 | `unproven` | A draft no check that must pass has passed on, or one where a row such a check's entry names was held back while another row of it passed. Nothing failed, and nothing was proven either. |
| 3 | error | No verdict at all: the head, the pull request, or the check rows could not be read. |

Proof is the draft's rule. On a draft, exit 0 with `ready` says every check that must pass ran and passed, so that head
was proven; exit 0 with `unchecked` says the opposite, that the forge reports no check of it at all, so read the verdict
word and never the exit alone.
Off the draft `ready` says every row it weighed
passed, apart from the ones it names as skipped, and it weighs only the rows that still speak for the head, so a row a
later run of the same workflow replaced is not among them — which is not the same claim: a repository whose config.json
names no `github.requiredChecks` can reach exit 0 on a label sweep alone, since there is no check it must weigh against.
Naming those checks is what makes a `ready` off the draft mean proven too; until then, report the head as checked
without calling it proven. None of that reads across to `unchecked`, which weighs no row at all and is reported by its
own word, on a draft and off it alike.

The absence of a failure is never evidence. A workflow gated on the draft state reports no row for the jobs it holds
back, so a draft's checks can be a label sweep and a change detector while no test, lint, type check, build, or E2E has
run: that head is `unproven`, and a step that stops there says so in its report, by that word. No report, sign-off,
body line, or reply calls an `unproven` head checked, green, or verified, and no merge runs on that verdict.

`unproven` is the ready step's cue, since marking the draft ready is what makes the gated jobs run: where that step's own
conditions hold it marks it ready, then judges the checks again on the pull request that is no longer a draft, and any
merge waits for exit 0 there. A repository whose config.json names no `github.requiredChecks` declares no check that
proves a head, and one whose proving checks are all gated on the draft state can hold no such check's `SUCCESS` on a
draft whatever that list names: in both, every draft reads `unproven` for good. That is the correct reading of those
setups, not a misconfiguration, so report it as the state it is and go on; the fix for the first is to name those checks
in config.json (docs/config.md § Naming a check), and there is nothing to fix in the second.

`unchecked` is the third of these states, and the only one where the forge reports no check at all: a repository that
declares `github.checks` `"none"` runs its checks somewhere else, so that head owes the forge nothing and is proven by
nothing there either. The ready step goes on at it, as it does at exit 0 and 4, and the report names the verdict by that
word and the project's own CI as the evidence; it never calls such a head checked, green, or verified on this verdict,
and no step that claims proof — a judge's `land`, a sign-off, a body line, a reply — rests on it. Each of those names
the passing run of that CI for this very commit instead. Where a step would merge, the Human's explicit request is the
only authority, as it always is, and that run is named before the merge: nothing merges on this verdict unasked, since
no forge checks means the Human merges, and `aidrian pr auto-merge --check` refuses such a repository for declaring no
forge checks (docs/config.md § No forge checks).
It is no draft rule, so it does not arrive as `unproven`: a head with no row at all never reaches the rules above.
Without that declaration the same head is exit 3, the read with no answer it has always been — a repository whose
workflows are merely late to register answers exactly as one that has none, so only the declaration tells them apart.
No step infers it, and no branch grants it to itself: the command takes the key from the checkout it runs in, as it
takes the three check lists, and counts it only where the branch the pull request merges into declares it too, read
from the forge as the merge gate reads its own policy (docs/config.md § No forge checks).

## A ready pull request

A pull request that `autopilot`, the `orchestrator`, or `pr-review-loop` marked ready in this run gets no more pushes:
report the remaining items as follow-ups for a new pull request, and change nothing on its branch.
Any other ready pull request is worked as a draft is, in a session the Human runs: a person's review usually lands on one.

## Verify the premise

Before a finding gets a fix or reaches the Human as fact, read the code it names at `@{u}`.
A claim that something is missing, such as "no test covers the deny path", is checked with a search, not trusted:
reviewers often miss what sits in another file.
A finding that says a project knowledge doc is wrong is a conflict between two sources, not a verdict: read the passage it
cites once, then fix nothing and report it to the Human as disputed, naming the doc's owner (`harness-librarian`).
A premise that does not hold is `does not apply`, answered with the file and line that show it.

## Check the proposed fix

A true premise does not make the reviewer's fix safe. Before a fix goes to its owner, compare what it would change with:

- each condition an approval or sign-off on this pull request set, and each flow invariant in the review record;
- each fix brief, verdict, and decision of an earlier round on this pull request;
- the test it touches: a suggested test change must still fail on the mistake the test catches.
  The owner's brief asks for the proof: with the change in place, put that mistake back in the code under test,
  see the test fail by assertion, undo only that edit, and report both runs.

A fix that would weaken any of these is a conflict, not a `fix_now`: send it, with both sources, to the agent that set
the condition or made the decision, such as `product-manager` for a product condition or `security-engineer` for a
security one, and fix nothing until that agent answers. If it keeps its position, the finding is disputed.
A fix that changes a slice's closure criterion follows § A closure criterion proven elsewhere:
the Human approving a plan does not make the Human the owner of how it is proven.
Set `affects` from what the fix puts at risk as well as what the finding describes, and use the higher one:
a bot or engine finding carries only a severity, so its other axes are yours to set.

## A closure criterion proven elsewhere

A review finding can show a slice's closure criterion unmet as written while other tests already prove the behaviour it names.
The coordinating session settles it; it is not a question for the Human.
It covers a slice's closure criteria only: an issue's acceptance criteria and non-goals, and a plan's declared acceptance criteria,
never change here, and a finding that would change them is a `scope_collision`.

- **The default.** A finding with no `plan_change`, a `plan_change` with any condition below unmet, or a coordinator who doubts
  the reviewer's `kind`: the slice keeps its criterion, and the developer meets it as written.
- **`proof`**: the coordinating session decides it when every condition holds:
  - `existing_tests` names at least one committed test that uses no test double for any component the criterion names;
  - `break` changes the behaviour the criterion names, in production code and never in a test, and leaves every module loading;
  - in the fix pass already under way, within its round cap, the developer applied `break` and every test in `existing_tests` failed
    by assertion; a suite that failed to load rejects the run;
  - the developer undid only the `break` edit, never with checkout, restore, or stash on a slice file, reran `existing_tests` green,
    and showed in `commands_run` the same slice hash before the break and after the undo: `git diff <slice base> | git hash-object --stdin`,
    and `git hash-object` on each file `git ls-files --others --exclude-standard` lists;
  - on a slice that touches a critical flow or had a security review, its gate owner, `product-manager` or `security-engineer`,
    answered fresh, dispatched with the `plan_change` and the break run: from `product-manager`, every `critical_flow[].sign_off`
    for the flows the slice touches is `approved`; from `security-engineer`, `sign_off` is `approved` with no security `fix_now` open.
- **`promise`**: a finding or fix proposes dropping or changing behaviour, or a parity row or non-goal of a plan with no issue.
  A proof that fails a condition above is not a `promise`: the default applies.
  `product-manager` returns `decision_options`, and `knowledge/references/decisions.md` routes it.
- **Record.** One `planning-agent` dispatch writes the change with all its evidence, and in the same write adds any evidence
  in a later slice to that slice's closure criteria, so the run cannot close without it.
  The change counts as made only once the reread plan shows both. Its revision history entry credits whoever decided it:
  the coordinating session for `proof`, the decision's owner for `promise`.
  The next `pr-write` run lists it, a pull request update included.

## Fix passes

A finding or a failing check gets at most 2 passes: the fix, and one corrective pass when the review or the check says
it is not fixed or broke something. After the second pass it is `blocked`, with the reason, and goes to the Human.

## Pushing a fix

Push each fix commit at once, after only the tests of the files it touches (`aidrian test changed`). CI runs the full suite
on the pushed head, and a reviewer's re-check runs on that head beside CI, never as a gate before the push.
In a project that turns it on, the push-first hook refuses a full suite while the branch holds a commit its remote lacks.

## Proportion

Fix every finding a review identified; never leave one silently open. Do not go hunting for new ones.

- A rare edge case is a finding whose likelihood is `contrived`; a `plausible` one is not rare. Chase none,
  but the table, not this list, decides each finding a review raised, a trivial contrived one included.
- A gap a handoff names in its `risks` goes through `aidrian pr disposition` with its axes, like a review finding,
  instead of staying prose: a `fix_now` goes to its owner by the `orchestration` skill § 4.
- When `knowledge/references/decisions.md` § Size it first calls for a count before a finding's fix, the count is evidence for `likelihood`,
  in the vocabulary's own words, over a window long enough to have met the condition.
  It never lowers a finding on security, money, lost data, or another person's data.
- The table decides what blocks: a finding blocks while it is `fix_now`, whatever setup it needs,
  unless a body line accepts it (§ Disposition actions).
- Each round's findings get one fix pass. Add no hardening, check, or config that no review found.
- When the fixes since round 1 pass half of what the pull request first added, or a finding comes back at a spot already
  fixed, stop before the next pass: whether the rest is worth its cost is a `scope` decision.
  From round 2 on, every `fix_required` result of `aidrian pr review` names which of the two this round meets in
  `proportion.raised`, with the reasons and evidence. It stops nothing and its exit stays the same: the stop is this step.
- Under full autonomy, or the team's `github.autoMerge.allow` on the default branch and the base, the stop asks no one,
  and `proportion.stop` splits the round's open work. Fix only its `fix` findings and the `unnamed` ones: those in the
  files the pull request first changed, every `high`, `critical`, or security finding, and every finding of the review
  bot's, wherever it sits. Leave its `overflow` unfixed, then push. A `stop` with `unfiled` lists every finding in `fix`:
  the filing could not take them, so fix them all. `unfiled` says why: a consent read that failed, no review bot set, a
  stage the Human took over, or a record the filing refuses.
  Once only overflow is open, the review step stops with `round_limit` and `proportion_stop`. The overflow is then filed
  as one follow-up issue by § At the cap: full autonomy files the findings in `pr-review-loop`'s `references/review-plan.md`,
  with every check of the round cap's filing under the same consent, and the pull request finishes. What no route files
  waits for the Human.
  The filing bounds the cost. Fixes inside the first files can still grow the change, so they stay under the round cap.
- With neither consent, the stop is a `scope` decision. Its options: fix the open
  findings within the round cap, record the open findings whose disposition is `accepted_residual`
  as accepted residuals; any other follows its own disposition action; or split the pull request.
  Its class is `backlog-rank`: the question is which findings get fixed now and which become residuals or follow-ups.
  No option writes data, reaches outside the repository, or merges unreviewed, so run, as `knowledge/references/decisions.md` says:

  ```bash
  aidrian decisions resolve --domain backlog --class backlog-rank --reversible no,no,no,no
  ```

  - `decide`, with `secondLook` `null` or its `minSeverity` above `low`, this stop's severity: fix within the round cap.
    The record is the `decision_made` row `resolve` logs and one line in the report: it writes no rule, so it takes no marker.
  - `decide` with a `secondLook` at `minSeverity` `low`: it names a second look for this stop, which records nothing for one
    to read, so run none and treat the answer as `ask`.
  - `ask`: ask the Human, and in an unattended run park it with class `scope`, whatever `unattended` says.

  The round cap and the extra rounds past it are unchanged: this settles only the cost question before the cap.

## Disposition actions

`aidrian pr disposition` gives each finding one action; `--vocab` defines every word.

| Action | Meaning |
| --- | --- |
| `fix_now` | Fixed in this pull request, by its owner. |
| `accepted_residual` | No code fix: a short code comment at the line, and a line in the body's Accepted residuals section, through the `pr-write` skill. |
| `acceptable_as_is` | No fix: a reply with the reason. |
| `drop_unless_cited` | A low finding that reaches only internal readers, needs a contrived setup, or costs a structural change: no fix unless it cites a written project rule, which `--cites` turns into `fix_now`. Otherwise a reply with the reason; an engine finding with no security mark that blocks `aidrian pr review` also gets a body line `<title> (<file>): <why>` through the `pr-write` skill, which passes `aidrian decisions residuals`, then the next step. A security-marked one is fixed and never named in the body. |
| `needs_axis` | A person's comment lacks likelihood or affects: set them from the comment and the code, or ask its author. |

A `fix_now` finding stays open when its reviewer records it `accepted`: acceptance alone clears nothing.
A body line may clear two kinds: a `fix_now` finding its reviewer recorded `accepted`, and a `low` finding the table
gives `drop_unless_cited` that cites no rule, open or accepted, an exec reviewer's included.
A low that cites a written rule, from any reviewer, is `fix_now`, never a dropped low: a body line clears it only as the first kind,
and never an exec reviewer's, which records no `accepted`.
Either stops blocking only while the body's Accepted residuals section has a line that names it, written with the `pr-write` skill:
`<title>: <why>`, or `<title> (<file>): <why>`, the title exactly as the finding gives it.
The line records who ruled, such as the Human or `product-manager`, and passes `aidrian decisions residuals` like any residual.
The next `aidrian pr review` reads the body, and the finding blocks again once the line goes.
This holds only for a `medium` or `low` finding from a pull request inside the team.
A `high`, `critical`, or security finding, or the twin of one, is fixed: no line clears it.
A `medium` one on its line, or a finding above low or marked security left open, can make `aidrian pr auto-merge` refuse,
unless a stand-in filed for it holds. When the gate refuses for such findings, the session owns the refusal: fix each finding
and run another review round, or take the `route` the gate's `--check --json` gives, as `pr-review-loop`'s
`references/review-plan.md` says: `file-residuals` by § Full autonomy files the residuals, which the team's
`github.autoMerge.allow` also backs with full autonomy off, `file-findings` by
§ At the cap: full autonomy files the findings, and `await-bot` by running `route.command`,
which asks the review bot when no request covers the head and waits for it, then asking the gate again.
Hand the merge to the Human only as the last resort, when none of these can clear it, and say why.

## The bot is out

For the whole task once `aidrian pr await-review` reports `no_reviewer` (exit 0; config.json `github.reviewer` is `null`
or `"none"`), `blocked_quota`, or `round_limit`; for one round when it reports `timed_out` after its retry.
Without the bot, review rests on the `pr-review` skill and people's comments, which `pr-review-loop` answers.

## A review round

A round is one review of the current head: the bot's, or the `pr-review` skill's when the bot is out, with every comment
and check it raises answered. config.json `github.maxReviewRounds` (default 3) caps these rounds.
The bot count is another number: `codex_rounds` in the `aidrian pr await-review` JSON counts the bot's reviews on the pull request,
including any before this run. `aidrian pr await-review` holds that count to the same cap and reports `round_limit` (exit 4)
there, which can arrive before the round count reaches it. `--round` of `aidrian pr disposition` takes the review round the finding arrived in: `round` of `aidrian pr review`, or `codex_rounds` for the bot's own comments.

At the cap, with config.json `github.extraRounds` on, `aidrian pr await-review --request` and `aidrian pr review` may
return `extension_check` (exit 10) or `extension_ask` (exit 11) instead of `round_limit`. Run the judge the status
dispatches, or ask the Human its question, as the `pr-review-loop` skill's `references/review-plan.md`
§ At the cap says. A granted round raises the cap by one, for one round; the next cap checks again.

## Disputes in an unattended run

A disputed finding in an unattended run is parked as a Decision for the Human, with both positions. It is never fixed.
