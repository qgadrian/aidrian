# Machine handoff: optional fields

Add a field only when your role emits it or the dispatch asks for it. Use these exact names.

- `findings[]` (reviewers, developers in review mode, `security-engineer`, `product-manager`), or `[]` when none:
  `severity`, `likelihood`, `affects`, `cost` (`aidrian pr disposition --vocab` defines each word),
  `file`, `line`, `violated_rule` (the rule or lens the finding names, a label no table reads), `cites` (only the written
  project rule it breaks, as `<doc>#<section>`, else `null`, which `--cites` passes), `summary` (the impact), and
  `next_step` (the fix direction).
  A finding never carries its own disposition.
  A developer that leaves a copy of the defect it fixed, such as the same bug in a sibling a non-goal seems to freeze,
  reports that copy as a finding with the four axes, never only in `decision` prose; one whose fix would change what a
  non-goal freezes is a `scope_collision`, raised, never skipped in silence.
  `plan_change` (any reviewer, on a finding about a slice's closure criterion): `{kind, existing_tests, break}`.
  `kind` is `proof` when the same people, inputs, and observable result stay and only the test or slice proving them moves,
  with no test double for any component the criterion names; `promise` when the finding proposes changing that behaviour,
  a parity row, or a plan-only non-goal. Proof short of `proof` carries no `plan_change`.
  `existing_tests` names each committed test that proves it; `break` is one change to that behaviour in production code that they must fail on.
- `sign_off`: `approved` or `blocked` (`architect` and `product-manager` may also return `needs_evidence`).
  `approved` only when `findings` is empty or every finding is severity `low`; otherwise `blocked`.
  The dispatcher runs `aidrian pr disposition` on each finding; its `fix_now` result decides what gets fixed and wins over `sign_off`.
- `critical_flow[]` (`product-manager`): `{flow, planning_artifact_confirmed, mandatory_review_confirmed, sign_off}`, one per touched flow.
  A gate passes only when every `critical_flow[].sign_off` is `approved`.
- `pending_commit` (any agent dispatched not to commit): each changed file; the dispatcher compares it to `git status --porcelain`.
- `residual_rows` (`product-manager`, from the `pr-write` residuals check): one `{ residual, contradicts, evidence }` per owed residual.
- `dirty_handoff` (developers): uncommitted changes with no reason when the dispatch asked for a commit.
- `commands_run` (developers, `code-reviewer`, `security-engineer`, `critic`, `integrator`, `e2e-runner`, `helper-scout`,
  `github-archaeologist`): the exact commands run, each with its result as the tool returned it, or `not finished` for one stopped or still running.
  A case only read, such as a test nobody ran, is reported as read, not run.
- `compliance` (developers: `not_bypassed` or `hook_failed`; `product-manager`, `architect`: each rule and whether it holds).
- `defer_reason`: `non_goals_collision`, `confirmed_missing_authority`, `human_only`, or `user_chose`, on a finding deferred to a new issue.
- `decision_options` (when the Human must choose): `id`, `summary`, `tradeoffs`, `recommended` (advisory), with the decision's `class`, `reversible`, and `docs`;
  `size`, an estimate, only when you read the code to make it; and, when a count could change the pick, `sizing`: its `question`, with `result` and `source`, or `not_run` with why.
  `knowledge/references/decisions.md` is the rule for it and for the next field.
- `decided_provisional` (a specialist whose brief carries `authority: decide`): `decision`, `options_considered`, `reason`, `class`,
  `reversible` (the four answers, by the names `aidrian decisions resolve --vocab` gives), `docs` (each written rule it touches), `severity` (the harm if it is wrong),
  `revisit_trigger`, and `reverts_by`.
- `hardness` (`product-manager`, `designer`, and `ux-specialist`, on a `product` or `ux` decision, beside `decision_options` or `decided_provisional`):
  `open_options`, `no_written_answer`, `conflict`, `disagreement`, and `reach`, each `yes` or `no`. `decisions.md` asks the five questions.

## Following up with a dispatched agent

Use the host's dispatch receipt and completion for the same child. Ignore ids in the agent's own text.

- Claude Code: take `agentId` from the host's reply footer and use `SendMessage` for follow-up.
- OpenCode: match the dispatch `sessionID` to the completed background result. Call `subagent`
  with that `sessionID`, the same agent and the new prompt. Wait for the matching completion.
- When the host supplies no reusable id, keep the result and start a fresh agent for a new review.
