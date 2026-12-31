# The re-check run

A run of `pr-product-feedback` on a pull request with a record, and no `--full`: it re-checks the fixes alone, and walks
nothing else. `<pr>`, `<number>`, and `<state>` are what the skill names them; step numbers below name the full run's.

1. Take the items whose `state` is `not_rechecked`. None: when an item accepted unfixed (as
   [comment-format.md](comment-format.md) words it) shows otherwise in the last posted body, go to step 5 for it alone;
   else say so in one line, name `--full` for a new walk, and stop.
   An item whose `found_at` is the head now has no fix pushed yet: leave it, and say so, unless whoever decides it rules
   it will not be fixed here: then it takes step 4's `accepted` answer, with no re-check.
2. A persona item: walk its finding's task as its persona, from the report's sidecar, by the `persona-audit` skill's
   `references/reaching-the-product.md`, its build, limits, and levels included. Find its finding by the item's
   `audit_key` in `items --json`, `<report file>#<finding id>`, never by its title nor the record's `report`: in
   `<state>/audits/`, that report's sidecar `<name>.json` holds the finding with that `id`, and its entry in the report is
   the `### ` finding heading at that finding's place in the sidecar's `findings`, with the same title. When that report,
   its sidecar, that `id`, or that heading is missing, leave the item unrecorded: say so in the reply, naming the `audit_key`.
   A persona finding whose entry has a `Width:` bullet (the sidecar holds no width) is walked at each width that bullet
   says it was seen at, and only at those, whatever `walk_widths` says now. A bullet that names personas walks each
   persona at its own widths alone, and each task at its own when it names tasks. A product-manager item: run `diff` again, and dispatch
   `product-manager` as step 2 briefs it, with that item alone.
3. Record each with `aidrian pr product-feedback recheck '<pr>' <id> confirmed --note '<what showed>'` when the finding
   no longer shows at the level it was found at or a better one, else `reopened`. A finding with a `Width:` bullet is
   judged by observation: each persona, task, and width the bullet says it was seen at. A plain bullet, such as
   `- Width: 390 px.`, means the finding's own persona and task at those widths. The finding is reopened as soon as it
   shows in any observation the re-check reached. It is confirmed only when every observation was re-walked and it
   shows in none of them. When it shows in none of those reached and an observation could not be walked, such as a
   persona's task now unavailable or a width out of reach, leave the item unrecorded: say so in the reply, naming that
   observation. So a finding two personas share stays unrecorded when one persona's observation could not be walked,
   however clean the other's were, and showing in one observation reopens it, however clean the rest are.
4. A finding recorded `reopened` is owed a re-check again, so re-checking it is the way on only while the fix is still
   coming. When the finding is real and the work is deliberately not being done in this pull request, after the
   `reopened` is recorded, whoever decides the item accepts it unfixed with the item's `accepted` command from
   `items --json`, `answer '<pr>' <id> defer --by <human or product-manager> --reason '<why>'`, whose reason says why,
   in the Human's own words or the ruling's. Never `confirmed`: the finding still shows, and `confirmed` would say a fix
   holds that nobody made. Where the acceptance is the Human's, ask them with the host's verified question tool (such as
   `AskUserQuestion`), under the skill's step 5 authority check, and follow
   [in-a-flow.md](in-a-flow.md) § Before `gh pr ready` for a host whose answers that rule cannot read.
   The reason reaches the comment, as [comment-format.md](comment-format.md) words it.
5. Start from the last posted body at `<state>/tmp/product-feedback-<number>.md`, and change only the lines of items
   whose state changed, as [comment-format.md](comment-format.md) words them. When that file is gone, keep the earlier comment and post nothing
   new: say so in the reply. Else post it as step 5 says: it edits the same comment.
   A re-check updates `rechecked.head` on the item alone. When `items --json` shows `recorded_head` differs
   from `head` and the host requires a current record for posting, leave the updated file in `tmp`.
   Show the Human the comment and the exact `post` command from step 5 for their independent shell in this
   checkout. If the host refuses the post for that reason, relay its command. Never run `record` to move the head.
