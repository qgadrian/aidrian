# Briefs

What a brief from the `orchestrator` holds beyond its slice, and how to correct one an agent is working on.
Read it before the first brief, before you retract or replace a brief, before you send new work to an agent that
handed back, and before several pull requests land on the default branch.

For implementation follow the `knowledge` skill's `references/application.md` before dispatch and again
on return: keep the expected tags with the brief and check current coverage before review.

## Independent sessions

Only for explicitly authorized exchanges, send the original session ID, a unique request ID, blocker and evidence requested.
Delivery leaves the blocker pending. Include this instruction for the recipient:
on resolution or definitive block, reply once to that authorized session with the request ID, blocker, outcome and evidence.
Never acknowledge a return.

Owner: match the sender, request ID and blocker to a pending request. Ignore stale or duplicate returns.
Recheck current assignment, approval, role availability, latest state and ownership once.
Resume only unfinished authorized work under supervision. Never duplicate live work or bypass a
pause, cancellation, pending approval or missing owner. A still-blocked item stays blocked.

## The handoff file

Every brief names its machine handoff file on its own line:
``Handoff file: `<state>/dispatch/<branch>-<slice>-<agent>.json` ``, an absolute path in backticks, with `<state>`
expanded to the folder `aidrian state` prints, each `/` in the branch written as `-`, and the agent's name last.
The line is a destination, never an input: nothing is placed there for the agent, so the line above it tells the agent
to write its handoff there; put context the agent needs in the brief itself:

```
Write your handoff to the file on the next line.
Handoff file: `/abs/state/dispatch/<branch>-<slice>-<agent>.json`
```

The marker line holds only the path, because the marker names the first word after `Handoff file:`, or a backtick-quoted
value there: an instruction written there, as in `Handoff file: write your handoff to <path>`, names the path `write`.
The backticks keep a state folder with a space in its name whole; unquoted, the path would end at that space.
Leave them out only when the path itself holds a backtick, as a branch name may: an unquoted path stops only at whitespace,
so it needs a path with none. No marker can hold a path with both, so pick a branch name without a backtick.
An agent that read the marker as a file to open reported it absent from disk and worked from the prompt instead, which
costs a read and a round of doubt.
The agent writes its handoff there, then sends a short summary. On Claude Code the stop hook fills only that file when
the agent does not, and sends the agent back once for a marker whose path is not absolute, such as one that still says
`<state>`. A role with no write tool and no shell, such as `explorer` or `product-manager`, returns its handoff as its
final message, and its brief says so in place of the line above the marker; unless the file changed after this dispatch
began, which is a stop hook filling it, the dispatcher writes the JSON object that message holds there itself, without
its code fence, replacing any file an earlier dispatch of the same role left, since a stop hook fills it only on a host
and a stop that run one.
The file is the record: read it after the agent returns, since a handback can reach another session, or none.

## Freezes and sibling copies

A brief carries a non-goal that freezes something as the meaning it keeps, such as "hospitality wording keeps its
meaning", never as bytes: a freeze is no reason to leave a defect in the frozen copy. A brief to an implementer says
that a copy of the defect it fixes that it leaves, frozen or not, goes in its `findings` with severity, likelihood,
affects, and cost, so `aidrian pr disposition` rules on it, and that a fix that would change a frozen copy's meaning is
a `scope_collision` it raises. A copy named only in `decision` prose once shipped with the bug the fix left in it.

A design brief, to `architect` or a `planning-agent` that asks for a design, freezes behaviour the same way: "do not
change X" never asks for the smallest diff to X's code. It asks for the cleanest design that meets the goal and names
the project's separation and always-on invariants, from its instruction files, such as `AGENTS.md`, and its `always`
and `product_sensitive` knowledge, to weigh. A design that adds a branch or seam inside a shared path for one mode
says why a per-mode boundary, one entrypoint that resolves a strategy per mode, was rejected. Before relaying the
design to the Human or a planner, check it once against those invariants.

## A decision on record

Before a brief changes behaviour, look for a decision that already settles that behaviour:

- `aidrian decisions list`, for the decisions on record in the project's knowledge docs;
- the Decisions locked of the plan, the issue, and any handoff brief, and the project's decision records.

When one settles it, the brief keeps it. Changing it is a new decision: ask the Human as a yes or no question that names
the decision and what the brief would change, and send no brief against it before the answer.

## Retracting or replacing a brief

A running agent may act on a brief before a retraction reaches it.

1. Stop the agent, or send it a message that asks what it has done, and wait for its answer.
   When its work became obsolete while it waits on something, stop it: a message can wait until its turn ends.
2. Read what it changed in its worktree: `git -C <worktree> status --porcelain`, `git -C <worktree> log --oneline <base>..HEAD`,
   and `git ls-remote --heads origin <branch>` for a push.
3. Reconcile prior actions against the original brief, the handback and the verified state. Record in the
   replacement brief or handoff which obligations are retired and which remain outstanding, with their owners.
   When evidence is missing or stale, leave the obligation unresolved until independently verified against
   the current dispatch. Verify before retrying; never repeat a correction already made.
4. Brief one owner on the remaining correction, naming each change to undo or keep.

Never send a retraction and go on as if it landed.

## Dropping an approach

A pause or advisory review leaves drafts open. Act only on a decision within the assignment's authorized scope.

1. Match the decision to the pull request. Verify ownership, head SHA and status against the handoff.
   Coordinate with active writers and owners of dependent work; confirm they have stopped or redirected affected work.
2. Recheck immediately before closing. Close only an unchanged, open, superseded draft owned by this assignment
   and only with permission to close it. Explain why on the draft, link the decision and evidence, and keep the branch.
   Read back the status and head to verify closure. On uncertainty or a mismatch, hand off rather than assume closure.
3. If permitted, update the parent tracker with the verified disposition, evidence and next step. Otherwise record
   those in the handoff with the owner of the pending update. Keep unmet acceptance criteria open.
   Resume remaining authorized work in the same turn.

## Resume or fresh dispatch

A message to an agent that handed back resumes it with its whole history. Once it has sat idle 5 minutes, its prompt
cache has expired: the resume writes that whole context to the cache again, often 200K tokens, and every later request
carries it, about 3 times what a fresh agent's requests carry. So for new work, such as a follow-up, a fix round, or
another review, dispatch a fresh agent of the same type, with its previous report and the new request as its brief.
If the host binds handoff markers at launch, a resume cannot change them. For changed markers, wait for
prior work to settle, reconcile it as above, then dispatch a fresh child with the new markers.
With unchanged markers, resume the same child only when the work needs history that report leaves out.
On Claude Code a hook refuses such a resume once,
with the numbers; the same message sent again within 10 minutes goes through.

For separate answers, wait for each handback before the next resume. For independent tasks, separate agents
can work in parallel under the worktree rules. An acknowledgment is not completion.

A notice is not the only reading of a dispatch, and silence is no reading at all:
`aidrian report dispatches --session <this session>` ranks every dispatch of the window by the branch, commits and pull
request it left, from rows already written, with nothing to wait for. Read it before you report what your dispatches
are doing, before you treat a quiet one as working, and before you redispatch. One it shows unsettled is holding work
nobody has landed, whatever it reported: a commit the remote does not have, an uncommitted change in its worktree, or a
draft nobody marked ready. **Whether that agent is still working is a second question, which the same line answers**:
it says whether a stop ended the dispatch and how long it has been quiet, and a working agent holds all three of those
artifacts in the ordinary course of a turn. Read both, and never redispatch on the artifacts alone. A dispatch with no
branch and no pull request
recorded an hour in may have pushed nothing yet rather than done nothing, since a branch is recorded from its first
push: ask that agent what it has done, and read its worktree, before you send its brief again.
Check every obligation against any combined answer. For urgent retractions or corrections, follow
[Retracting or replacing a brief](#retracting-or-replacing-a-brief) immediately.

## Pushes and logs

Every brief to an agent that pushes says:

- Push only after the verification passed, chained with `&&`: `<test command> && git push`.
  Never `;`, a new line, or a script that pushes whatever the run returned.
  In a project run's issue session, the push is the one its first message names, `git push origin HEAD:refs/heads/<branch>`,
  in a call of its own once the verification and the commit passed: the hook refuses it beside a test, commit, or merge.
- Write logs and other scratch output to `<state>/tmp/<issue or slice>/`, a folder named for this agent's issue or slice,
  where `<state>` is the folder `aidrian state` prints. In a project run's issue session, the name starts with the issue key, as `<key>-<slice>`. Never a shared name, such as `scratchpad/test.log`:
  another agent may overwrite it. Report numbers only from a log this agent wrote in this run.

## Several pull requests onto the default branch

Land them one at a time, in the locked order:

1. Tell the next owner: "merge `<default branch>` now, nothing else lands first." No other owner merges the default branch
   into its branch, and no other pull request lands, until this one has landed.
2. Wait for its checks and its merge, by § 3 step 8 or by the Human, then go on to the next.

CI does not start on a head that conflicts with its base, so a run that never starts looks like a slow one.
When `aidrian pr checks <n>` stays pending and no run started, read `gh pr view <n> --json mergeable,mergeStateStatus`:
`CONFLICTING` goes back to the owner. A draft reads pending only while a row of its head is unfinished; once every row
it got is terminal the verdict is `unproven`, exit 4, so on a draft this reading answers a queued row and not a head
whose jobs never started. A conflict and a workflow that holds its jobs back look alike from the checks alone, and the
`mergeable` read is what tells them apart: make it on exit 4 as well, before the draft is marked ready, as
§ A head's checks as evidence has that step judge the checks again after.
