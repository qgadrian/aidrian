# The dispatch log

The dispatch log records which agents a session dispatched, what each cost, which knowledge docs it read,
whether it delivered the files it said it wrote, what each session cost and whether it reviewed the drafts it opened,
which of the plugin's rules blocked a tool call, and how often the Human overrode a decision an agent made alone.
`aidrian report` reads it, and `aidrian report health` judges what it read against thresholds.

It is `dispatch-log.jsonl` in the [state folder](project-folder.md#local-state): one JSON object per line,
on this machine only, shared by every worktree of the repository.
Three hooks append the dispatch, stop, side stop, and session rows on Claude Code, the last through a worker
(see [`session`](#session-when-a-session-ends)); on OpenCode the bridge's dispatch hook appends a dispatch row too,
with the child session ID when the structured results agree ([its limits](providers/opencode.md#limits)).
OpenCode's `SubagentStop` hook appends a `stop` row for each child session too, on a default install: that route is in
the bridge's default registry, so no plugin option is needed for it.
OpenCode writes no `session` row.
The plugin's blocking hooks append a `hook_deny` row,
the review commands append a `review_extension` row, `aidrian pr file-residuals --brief` a `judge_brief` row, or the hook before
an Agent tool call does in a project run's issue session, `aidrian pr review` a
[`dispatch_owed`](#dispatch_owed-when-a-reviews-dispatch-step-is-printed) row before it prints a dispatch step,
and `aidrian decisions` appends the decision rows,
only inside a project folder, and only while config.json `telemetry.enabled` is on:
[config.md](config.md#telemetry) has the switches.

The log is no longer only a record: under the [unattended waiver](config.md#unattended-waiver), `aidrian pr auto-merge`
takes a judge's verdict at the round cap only when a `dispatch` row of the recording session names that judge, so a
`dispatch` row now decides a merge. It is not proof: a session that can write the state folder can write a row.

A row holds names, counts, durations, costs, and file paths. It never holds a prompt, a command, or tool output.

## Rows

### `dispatch`: after each Agent tool call

| Field | Meaning |
| --- | --- |
| `ts`, `session_id` | When, and in which session. |
| `dispatcher` | The agent that dispatched: the subagent's type inside a subagent, `general-purpose` for a subagent whose call names no agent, else the session's `--agent`, else `main`. |
| `main_thread` | `true` when the session's main thread dispatched, `false` for a subagent: whether the hook's payload named no agent id, never the agent's type, which a subagent may share with the session. A row written before the field has none. |
| `resumed` | `true` when the call went on with an agent that ran before, by its `resume` or the `resumedAgentId` the host answered, else `false`. An agent resumed by a message has no `dispatch` row. A row written before the field has none. |
| `agent_id`, `agent_type`, `name` | The dispatched agent, as the host names it. `agent_type` is `general-purpose` when none was given. |
| `description` | The task label the dispatcher gave, cut to 80 characters. |
| `background`, `status` | Whether it runs in the background, and the tool's status, such as `completed` or `async_launched`. |
| `duration_ms`, `tool_uses` | Wall time and tool calls, as the host reports them. A background dispatch reports neither. |
| `prompt_sha256` | The sha256 of the prompt the dispatch sent, never the prompt. `null` when the call gave none. A row written before the field has none. |
| `brief_mark` | The mark on the prompt's first line, `<!-- aidrian-brief: <mark> -->`, as a brief the plugin generates carries one, else `null`. [The residual floor](config.md#the-residual-floor) proves its judge from this row: the one dispatch with the head's mark after the brief's [`judge_brief`](#judge_brief-when-a-residual-judges-brief-is-issued) row, whose `prompt_sha256` is the brief's, whose `main_thread` is `true`, and whose `resumed` is `false`. A row written before the field has none. |

On OpenCode, a verified child ID and `running` in both the result's `output.status` and `metadata.status`
set `background: true` and `status: "async_launched"`. Otherwise the row records `false` and `null`;
that does not prove a foreground call. On OpenCode 2.6.6, `node scripts/opencode-role-proof.mjs`
verified the child IDs and both background fields on all three launches: fresh, resumed and nested.

### `stop`: when a subagent ends

| Field | Meaning |
| --- | --- |
| `ts`, `session_id`, `agent_id`, `agent_type` | Which subagent. `agent_id` joins it to its `dispatch` row. |
| `tokens` | `input`, `output`, `cache_read`, and `cache_write` over the subagent's API requests, each request counted once. |
| `child_token_total` | Optional cumulative token count on a stop without a transcript. A nonnegative safe integer, including zero. No model or price is implied. |
| `tokens_by_model` | The same per model, with `cache_write_5m` and `cache_write_1h` apart, and `over`: the part of them sent by requests whose prompt was over the model's price row's `over.prompt`, all zero when none was, with `over_prompt`, that cutoff, or `null` when the row had no tier. It is what the report [prices again](#prices-at-report-time). A row written before the field has none. |
| `models`, `cost_usd` | The models it used, and the cost estimated from list prices as they were when the row was written (the host adapter's `modelPrices`, [Model prices](#model-prices)). |
| `requests`, `tool_requests`, `tool_calls` | Its API requests, the requests that made a tool call, and its tool calls, as on a `session` row's sides. |
| `docs_read` | The knowledge docs it opened with the Read tool or printed with a shell command (`cat`, `head`, `tail`, `sed`, `awk`, `less`, `more`, `bat`, `nl`), as `{ "path", "bytes" }`: index path and size. A shell path counts by its end, so `$W/docs/x.md` and a `docs/x.md` relative to a `cd` both name `docs/x.md`. `null` while `telemetry.docReads` is off. |
| `delivered` | `file` when every `.md` or `.json` path its last message presents as delivered exists, `missing` when one does not or a handoff file its brief asked for is not written, `pending` when nothing is missing but such a handoff file is not due yet, since a background task of its own still runs and a later stop is sure ([delivery check](hooks.md#delivery-check)), `chat` for none. A pending file is never in `paths`, even when the message names it, nor is a file that does not exist and that its brief marked under a name not its own. |
| `paths` | Those paths, at most 20. |
| `running` | The background shells and agents it started that still ran as it stopped: the [background check](hooks.md#background-check). A row written before the field has none. |
| `handoffs_written` | How many handoff files its brief asked for the hook wrote from its final report, as the [delivery check](hooks.md#delivery-check) does when the agent did not write one. A row written before the field has none. |
| `output_sha256` | The sha256 of the subagent's final report (the message of its last handback call, else its last message), its CRLF line ends made LF and its ends trimmed, never the report; only on a stop that ended its work: not sent back, nothing undelivered or pending, no task of its own still running. `null` on any other. [The residual floor](config.md#the-residual-floor) takes a judge's verdict only as the text with this hash. A row written before the field has none. |
| `sent_back` | `true` when the hook sent the subagent back at this stop, `false` when it let it end. A row written before the field has none. |
| `sent_back_for` | Why it was sent back at this stop, among `background`, `missing_file`, `handoff`, `marker`, and `evidence` ([send-back causes](hooks.md#send-back-causes)), several when several held; `[]` when the stop ended. `sent_back` is `true` exactly when it is not empty. A row written before the field has none. |

`cache_write` is `cache_write_5m` plus `cache_write_1h`: the cache writes kept 5 minutes and 1 hour, which cost 1.25x and 2x the input price.

When the transcript is absent, unreadable or empty, the stop carries `usage_missing: true`.
Its `tokens` zeros and empty doc list are placeholders. Only an explicit `child_token_total` measures
tokens on such a row. A readable transcript takes precedence and with no requests still measures zero.
Reports never infer missing usage from the host or from zeros in older rows.

A forked subagent's transcript starts with a copy of its parent's requests, and those stay the parent's:
their tokens and Read calls count on the main conversation's `session` row, or on the `stop` row of the subagent
that the `.meta.json` beside the transcript names as `parentAgentId`. Each request counts once.

When `delivered` is `missing` and Claude Code marks the stop as a first one (`stop_hook_active: false`), the hook sends
the subagent back once: it is told which paths do not exist, and either writes them, corrects its report, or says it
removed them on purpose. Its second stop always ends, and writes a second `stop` row; the report counts the last one.
A stop that ends with `delivered: missing`, such as that second one, has `sent_back: false`.
For `running` above 0 the hook sends the subagent back to wait at each stop, up to 5 in a row
([background check](hooks.md#background-check)), so a stop with `running` above 0 and `sent_back: false`
is a subagent that went idle with its task still running.

### `side_stop`: when an agent the host runs for itself ends

Claude Code runs agents nobody dispatched, for a prompt suggestion and a compaction's summary, and their stops reach the
same hook ([Side agents](providers/claude-code.md#side-agents)). Each gets a row of `ts`, `session_id`, `agent_id`, and
`agent_type`, the main session's agent as the host sent it, or `null`. It is an event of its own, so no report counts it as a
run, a missing usage, or a send-back. Before this row existed, such a stop was a `stop` row with no requests, often under
the session's own agent, so reports over those days count it as one.

### `session`: when a session ends

| Field | Meaning |
| --- | --- |
| `ts`, `session_id`, `agent`, `reason` | Which session, its `--agent` if any, and why it ended. |
| `duration_min` | From the first to the last transcript entry. |
| `effort`, `effort_varied` | The effort of the main conversation's last request, or `null`; `effort_varied` is `true` when its requests used several. |
| `models`, `tokens_by_model`, `cost_usd`, `cost_by_model` | Tokens and estimated cost of the whole session, subagents included, per model and in total. `tokens_by_model` holds each model's tokens as on a `stop` row, `over` included; a row written before `over` has the rest. |
| `main`, `subagents` | Each side's `tokens`, `tokens_by_model` (as the session's, for that side alone), `cost_usd`, `requests`, `tool_requests` (requests that made a tool call), and `tool_calls`. A row written before a side's `tokens_by_model` has the rest. |
| `subagent_count` | How many subagent transcripts the session has. |
| `docs_read` | The knowledge docs the main conversation opened, as on a `stop` row. Each subagent's reads are on its own `stop` row. |
| `skills` | The skills the session ran, by a Skill call that succeeded or as a slash command that names one of this plugin's skills, such as `aidrian:autopilot`. |
| `drafts_opened` | The `gh pr create --draft` calls whose result names a pull request URL, so a refused call does not count. |
| `review_runs` | The runs of the `pr-review-loop` or `pr-review` skill, and of `aidrian pr review` or `aidrian pr await-review`, read as `skills` and the next paragraph say. |

A request found in both the main and a subagent transcript counts as the main conversation's.
`skills`, `drafts_opened`, and `review_runs` cover the main conversation and its subagents, each call counted once by its id;
they hold names and counts, never the command or its output.
A draft create and a review run are read from the commands a Bash call runs, as the shell would split it:
a continued line, `&&`, and a command substitution count, and an `echo`, a heredoc body, or a quoted pattern that names one does not.
A tool call counts only by its result, matched by its id, because a hook or the permissions can refuse a call after it is written.
A Skill call and a draft create whose result is an error count nowhere: a hook's refusal, a permission denial, or the user's rejection.
A review command whose output stays in the result counts only when its result holds the JSON object `aidrian pr review`
or `aidrian pr await-review` prints, a `"status"` that one of them prints followed by `"pr"`, whether the result is an error or not.
One that sends its output to a file (`> r.json`) prints none, so it counts by its recorded tool result instead: one with no
error, or one that starts `Exit code 9` (`human_required`) or `Exit code 11` (`extension_ask`), as the
[review-loop check](hooks.md#review-loop-check) reads it.
A redirected review call the host runs in the background, asked for or moved there at its timeout, has its launch as its
result, which shows nothing of how it ended, so it counts as no review run.
An exit code cannot tell: it is the whole line's, so `aidrian pr review 12; test -f x` can fail after a review ran,
and `false && aidrian pr review 12` fails with none. The command's own text, which a refusal quotes, is never read as its output.
A call with no result, as in a session cut off mid-call, counts nowhere.
A slash command has no tool result, because the host runs it before the turn, so it always counts.
A session whose transcript holds no API usage writes no row, and so does a session on a host that keeps no transcript
the harness can read: the row needs a `transcript_path` the worker can read once the session has closed, and such a host
sends none. The sessions view names those hosts rather than reporting their sessions as none ([Sessions](#sessions)).
A resumed session that ends again writes another row over its whole transcript; the report counts the one that ended last.
The session-end hook does not write the row itself: it hands the payload to a detached worker, `session-row.mjs`, and exits,
because Claude Code cancels a SessionEnd hook after a short time and reading a long session's transcripts takes longer.
The worker writes the row after the session has closed, with `ts` set to when the session ended, so two rows of one session
can land out of order and still count the right one.

### `hook_deny`: when one of the plugin's rules blocks a tool call

The Bash rules, the main-checkout rule for writes, the [agent gates](hooks.md#agent-gates), the config guard,
the [tracker write guard](config.md#tracker), and the question names check write one row per block, while config.json `telemetry.hookDenies` is on.
The call is still blocked when it is off.
The tracker write guard's refusal of a write with no read yet, when it names a read to call, writes no row when it happens,
since every session that writes meets it.
It writes one row at the end of a session with no read recorded, on a host with SessionEnd: [config.md](config.md#how-a-write-is-judged) has the rule.

| Field | Meaning |
| --- | --- |
| `ts`, `session_id` | When, and in which session. |
| `rule` | Its name: `git-hook-bypass`, `git-amend`, `git-reset-revert`, `process-kill`, `grep-exit-chain`, `attribution`, `stale-body`, `pr-body`, `public-text`, `main-checkout`, `agent-gates`, `config-guard`, `tracker-guard`, or `ask-names`. |
| `tool` | The tool it blocked, such as `Bash`, `Edit`, or a tool an agent gate names. |
| `agent_type` | The agent that made the call, named as a `dispatch` row names its dispatcher: `main` for the main session, `general-purpose` for a subagent whose call names no agent. |
| `agent_id` | The subagent run that made the call, null for the main thread. A row written before the field has none. |
| `reason` | What the rule matched, at most 120 characters, as the list below says. |

The `reason` is:

- for a gate, the gate itself, such as `agents.explorer.deny has "WebFetch"`;
- for `tracker-guard`, the cause of the refusal, with the value refused, such as `team is "Other", and tracker.team.values allows "Notes"`,
  or, for the row at a session's end, `this session was refused for no read of the connected workspace, and no read landed`;
- for any other rule, the first sentence of its message, such as `this skips a git hook.`;
- never a parenthesized absolute path, such as the main checkout's folder, which is left out.

The row never holds the command. Its `reason` can name the file a write rule matched, as the message the agent reads does,
and the workspace or tool input value the tracker write guard refused.

### `review_extension`: when a check at the round cap decides

`aidrian pr review`, `aidrian pr await-review --request`, and `aidrian pr extend` write one row per decision of an
[extra-rounds check](review.md#extra-rounds): the check starts, the judge rules, or the Human answers; the signals' red flags go to the judge.

| Field | Meaning |
| --- | --- |
| `ts`, `session_id` | When, and in which session. |
| `repo`, `pr` | The pull request. |
| `source`, `round` | `plan` for `aidrian pr review`'s rounds, `bot` for the review bot's; the round at the cap. |
| `outcome` | `judging`, `asking`, `granted`, `denied`, or `stopped`. |
| `by` | Who decided: `judge`, `human`, `ceiling`, `catch_up` (a head that only caught up with the base retired the check), `unattended` (an extend over a red flag under `"auto"` and the unattended waiver, stopped with no question), `closing` (full autonomy's [closing round](review.md#the-closing-round), granted on a fix no round reviewed, or `stopped` when full autonomy was off before its round opened; a judge's verdict it follows writes no row of its own), or `null` while judging. `mechanical` (the signals) appears only in rows from versions that stopped on a red flag. |
| `signals` | The signals that raised a red flag: `converging`, `looping`, `drifting`, `bloating`. |

The judge's reason stays in the review record, not the row.

### `judge_brief`: when a residual judge's brief is issued

`aidrian pr file-residuals <PR> --brief`, with `--security` or not, writes one once the brief is reserved in the review record, before it prints it. [The residual floor](config.md#the-residual-floor)
counts only the rows after it, by their place in the log, so a log that no longer holds it proves no judge. A row before
it that names the judge's agent id shows an agent that worked before the brief, whose verdict never stands.

In a [project run](config.md#project-run)'s confined issue session the sandbox never lets the command write this log, so
the command prints the brief with no row. The hook before the Agent tool call, which Claude Code runs outside the
sandbox, writes the row when the session dispatches the judge (`lib/review/judge-row.mjs`). It writes it before the call, since a
foreground judge's `stop` row comes ahead of its `dispatch` row. It writes one row, only when all of these hold:

- the session's unattended mark names an issue of a project run, and its main thread dispatches;
- the prompt's first line is the mark of a residual or security judge, for one pull request and full head;
- the review record on this machine holds that head's brief of that kind, reserved and printed by this same session, with
  the prompt's own sha256;
- the log, with no row it cannot read, holds no `judge_brief` and no `dispatch` row with that mark;
- no one took the mark before: right before it appends, the hook creates `judged/<sha256 of the mark>` in the
  [state folder](project-folder.md#local-state), which that session can never write, and which no rotation or sweep
  removes. A command that writes the row itself creates the same file. An append that then fails leaves it there, so that
  head's judge is spent;
- before it takes that file, the pull request is the issue's own: the run's ledger gives the issue's branch and the
  repository, and the forge shows the pull request open, from that branch of that repository and no fork, at that head. It is one
  read, the last check, and ends within 10 seconds of the hook's start, inside the 15 that `hooks.json` gives the hook.

Otherwise it writes none, the dispatch goes on, and the log proves no judge, so the Human decides. One case refuses the
dispatch instead: the forge did not answer that read. A judge that ran then would be spent with no proof, while nothing
is spent yet, so the hook asks for the same dispatch again. Verified by `node --test`
on fixtures, not in a live run.

| Field | Meaning |
| --- | --- |
| `ts`, `session_id` | When the row was written, and the session that issued the brief, which must also dispatch the judge and record its verdict. |
| `main_thread` | `true` when the session's main thread issued the brief, `false` inside a subagent: whether the host answered an agent name, never the name itself, exactly as [`dispatch_owed`](#dispatch_owed-when-a-reviews-dispatch-step-is-printed) stamps it. The hook's row is always `true`, since the hook refuses every call that names an agent id. A row written before the field has none. |
| `brief_mark` | The brief's mark, as on the judge's `dispatch` row: `residual-judge` or, for [the security floor](config.md#the-security-floor), `security-judge`, then the repository, the pull request, and the head. |
| `prompt_sha256` | The sha256 of the brief, never the brief. |

**What `main_thread` cannot prove.** On a host whose adapter answers no agent name at all, as Codex's does, every row is
minted `main_thread: true`, and what then keeps a subagent's row from the root session is that the subagent's shell
carries a session id of its own. A host whose subagent shells inherit the root's session id and answer no agent name
needs its adapter to answer one, not a weaker filter in whatever reads the row. [The residual
floor](config.md#the-residual-floor) reads this field not at all: it proves the judge from `brief_mark` and
`prompt_sha256`, and from the `main_thread` of the `dispatch` row that follows.

Its other effect is a reminder. **A `judge_brief` row can cause one Stop send-back, which holds a session in its turn,
and any session that can write the state folder can mint one.** It gates, blocks and grants nothing beyond what the
floor above already says it proves: the [judge-brief check](hooks.md#judge-brief-check) reads an open row of the
stopping session, and the send-back asks that session to recheck the head in the review record and to dispatch the one
judge with the printed brief's own prompt, never a second. The [continuation object](hooks.md#the-continuation-object)
bounds it to one reminder an obligation, in a note of its own.

**The reader of an open row.** `judgeBriefObligation` (`lib/dispatch-owed.mjs`), beside the reader of
[`dispatch_owed`](#dispatch_owed-when-a-reviews-dispatch-step-is-printed) and by the same rules, answers the obligation
an open row of the stopping session names, so that a session which reserved a head's one judge and never dispatched it
can be asked to look again instead of stalling with its own record on disk and nothing reading it. It is a reader of its
own, not another arm of the owed one: this row carries no `repo`, `pr` or `head` field at all, so the repository, pull
request and head come out of `brief_mark`, which only `readJudgeMark` spells
(`lib/review/judge-mark.mjs`); the head may be 40 or 64 hex, where an owed row's is 40 — though no `--brief` run
produces a 64-hex one today, since the command refuses a head outside 7 to 40 hex both as an argument and as the head
the forge gives it (`lib/review/state.mjs` `SHA_REF`, applied in `lib/review/delegation.mjs` `readCurrent`) before the
mark is taken, so that arm of the grammar is reach the command does not have; and what closes it is the
judge's own dispatch rather than any later one. A mark that module refuses names nothing, so the row yields nothing. Its
whole answer is the three fields the continuation store validates, `kind`, `pr` and `head`, with no repository name, no
mark and no text, so nothing a row carries reaches the model as words. The brief's kind, residual or security, is read
from the mark and left out. A row whose repository is not the `owner/name` of the checkout's own origin is dropped, as
an owed row is, and where git cannot name the repository every row is.

**What it does not prove.** That a brief was printed, or that a dispatch is owed. The row is a reservation of the head's
one judge, and any session that can write the state folder can write one. The command marks the reservation `printed`
immediately after the row, so **printed-and-undispatched is the modal state**, and in it the brief cannot be printed a
second time: whatever reads this answer must recheck the review record on this machine itself, and must dispatch the
judge with the printed brief's own prompt, never one re-rendered, re-run or reconstructed, since a prompt whose sha256
differs by one byte proves no judge for that head. The reader cannot tell a printed reservation from an unprinted one
and does not try: `review/state.mjs` takes locks and snapshots and runs under `withGitFacts`, which is a cheap read in
I/O and an expensive one in import graph on exactly the Stop path this reader is a leaf of, and `printed` alone would
not prevent the one recovery that voids the head. A judge whose verdict the record already holds therefore still earns
one recheck.

**The main-thread rule.** The reminder needs the stamp itself: a row whose `main_thread` is `false` is dropped, and so
is a row that carries no such field at all. A row older than the field was written by a command with no agent test, so
a subagent's row of that vintage cannot be told from the root's, and a subagent's shell shares the root session's id —
inside the day such a row stays readable after an upgrade it would otherwise reach the root session's stop as the
root's own, asking it to dispatch a judge with a printed prompt it may never have held. The cost is that a legacy
main-thread row earns no reminder for that same day, which is the direction every rule here takes: a missed reminder
over a false one. [The residual floor](config.md#the-residual-floor) reads this field not at all, so a legacy row
proves a judge there exactly as before; only this hook's silence changed. What the stamp still cannot prove is stated
above: on a host answering no agent name every row is minted main-thread, and only the subagent's own session id then
keeps its row from the root session.

**What closes it.** A `dispatch` row of the same `session_id`, later in the log, whose `brief_mark` equals this row's
own — the judge's own dispatch, and no other dispatch of the session. No `main_thread` or `resumed` test joins it,
deliberately and more loosely than [the residual floor](config.md#the-residual-floor)'s own join, which keeps demanding
`main_thread: true` and `resumed: false`: a dispatch carrying that mark spends the head's one judge whichever thread
made it, so a stricter join would hold the obligation open and ask for a dispatch that can never be made again. This
join is a hook's silence, not a merge proof, and the floor's proof is untouched. A `dispatch` row written before
`brief_mark` existed carries none and closes nothing, so such a log yields one reminder asking for a recheck: the
conservative direction, and the one residual of this join.

**The read is bounded, and it fails open.** The window is the owed reader's: the last 512 KiB of `dispatch-log.jsonl`,
never the rotated part; a read that starts after the log's first byte drops its first line, even a whole row that begins exactly there, and the two readers share one read of it a stop rather than
reading it twice. The reader answers no obligation when `telemetry.enabled` is `false`, which also means no closing row
could have been written; when the log's path is no regular file, so a named pipe there makes no stop wait; when a line
of the window does not parse, or the window holds no whole line; when the row is older than a day, which is how long
its suppression entry lives; when the row is another session's, a subagent's, another repository's, or one git cannot
match; when its mark is no mark; when the row fell outside the window; and whenever the read throws. It answers at most
one obligation a read: the newest open row the session has not already been told of, with an earlier reservation
superseded by a later one of the same kind at the same pull request. Supersession is by the brief's kind together with
the pull request, never by the pull request alone: a head can hold a residual-judge and a security-judge reservation at
the same time, each its own mark, row and dispatch, so a closed row of one kind leaves the other kind's open row of that
same head still named. Within one kind the newer head wins outright, closed or not, since an earlier row of it is the
head the newer one superseded.

### `dispatch_owed`: when a review's dispatch step is printed

`aidrian pr review <PR>` writes one when its step comes back `status: "dispatch"`, right before it prints that step:
a row written after the work would record no work that never started, which is the whole point of this one.
Its one effect is a reminder. **A `dispatch_owed` row can cause one Stop send-back, which holds a session in its turn,
and any session that can write the state folder can mint one.** It gates, blocks and grants nothing:
the [review-loop check](hooks.md#review-loop-check) reads an open row as the turn's review step when the Stop payload
carries none, and the send-back asks the session to recheck scope, ownership and the head and to dispatch nothing twice.
The [continuation object](hooks.md#the-continuation-object) bounds it to one reminder an obligation.

| Field | Meaning |
| --- | --- |
| `ts`, `session_id` | When, and the session that ran the command, which must also be the session that dispatches. |
| `main_thread` | `true` when the session's main thread ran the command, `false` inside a subagent: whether the host answered an agent name, never the name itself. A subagent's shell shares the root session's id, so a row with `false` is dropped rather than delivered to the root session's stop. |
| `repo`, `pr`, `head` | The repository, pull request and head of the step the command printed, as the result carries them. A row whose `repo` is not the `owner/name` of the checkout's own origin is dropped, since the state folder is machine-local and shared by every worktree, and `--repo` names another repository. The match is by `owner/name` alone, never by forge host, which is the identity a hook can read without loading a forge: two repositories of that same name on different hosts are one repository to this filter, and a row of either closes or fires against the other. |

**What closes it.** A `dispatch` row of the same `session_id`, later in the log than the owed row, whose `main_thread`
is not `false` and whose `resumed` is not `true`. The fields are read that way, rather than as `true` and `false`,
because a row written before they existed carries neither, and reading a missing field as "not the main thread" would
send sessions back for dispatches they made. There is no brief and no `prompt_sha256` to join on, as
[the residual floor](config.md#the-residual-floor) has: `aidrian pr review` does not author the reviewer's prompt. The
dispatched agent's type is deliberately not matched either, because `agent_type` carries each host's own name for an
agent. So the row shows that the session kept dispatching from its main thread after the command named work, never
that the named reviewers ran: which passes actually ran is what the review record and `aidrian pr attest` hold, and
`aidrian pr review` re-reads them on its next call. A session that dispatched something unrelated closes the row.

**What it does not prove.** That the work is owed, or that it is undone. A row is evidence that a command computed and
printed a dispatch step; no sentence, skill or agent mints one, and nothing here reads prose. The reader's whole answer
is the three fields the continuation store validates, with no repository name and no text, so nothing a row carries
reaches the model as words.

**The read is bounded.** It falls on nearly every settled main-session stop, so the hook reads the last 512 KiB of
`dispatch-log.jsonl` alone, never the rotated part; a read that starts after the log's first byte drops its first line, even a whole row that begins exactly there. An owed row of the last day, with the
rows after it, is far inside that window; one pushed out of it, or into the rotated part at `telemetry.maxMb`, yields no
obligation, which is a missed reminder and never a false one. The log is opened once, non-blocking, and read only as a
regular file on that same descriptor, so a named pipe at its path makes no stop wait on it.

**Which hosts are reminded.** Only a host whose adapter declares `dispatchRows`, today Claude Code and OpenCode: the
closing row is written by the hook after an Agent call and by OpenCode's bridge, and a host that writes none, as
[Codex](providers/codex.md#no-dispatch-rows-so-no-owed-review-reminder) writes none, would leave every owed row open and
remind a session that had dispatched its reviewer. The command writes the row on every host all the same, since it
records what the command printed, and a row names the session that wrote it, so no session of another host reads it.

**It fails open.** The reader answers no obligation when `telemetry.enabled` is `false`, which also means no closing row
could have been written; when the log's path is no regular file; when a line of the window does not parse, or the window
holds no whole line; when the row is older than a day, which is how long the reminder's own suppression entry lives;
when the row is another session's, a subagent's, or another repository's; and whenever the read throws. It answers at
most one obligation a stop: the newest row still owed that the session has not already been told of, which is what
defers an earlier one to a later stop rather than hiding it behind the newest row for as long as that row is in the
window. Within one pull request the newest row wins outright, told or not, since an earlier row of it is an earlier head
or stage that the newer superseded.

Two cases let one reminder through for work that was dispatched, both bounded to that one reminder: telemetry switched
off and on again between the two rows, which hides the closing row, and a step printed into a closed pipe, as under
`aidrian pr review 12 | head`, which the command catches after the row is written. The reminder asks for a recheck and
says "Never repeat a dispatch", which is the only claim a machine-local row supports.

A failed read is reported where it happens and goes no further: the reader answers which read failed beside the
obligation, and the Stop hook ignores that reason knowingly, because the only channel a Stop hook has is the log the
read could not read.

### `draft_opened` and `draft_settled`: when a shell call opens or settles a draft

The [PostToolUse hook for Bash](hooks.md#session-ledger) writes these two rows, only on a host whose adapter declares
`transcripts: false`, today Codex and OpenCode. They are the draft half of the [review-loop check](hooks.md#review-loop-check)
there, since no transcript can be folded for it. It reads each call with `lib/transcript-actions.mjs` `shellCall`.
Like `dispatch_owed`, a row's one effect is one Stop send-back, and any session that can write the state folder can
mint one. It gates, blocks and grants nothing.

| Row | Fields | Written for |
| --- | --- | --- |
| `draft_opened` | `ts`, `session_id`, `main_thread`, `repo`, `pr` | A `gh pr create --draft` call, never one with `--dry-run`, `--help` or `--web`, that ended with no error the host reports. `pr` is the pull request its output links, or `null` when the output links none or several. `repo` is the linked repository, or else the checkout's origin, as `owner/name`. |
| `draft_settled` | `ts`, `session_id`, `main_thread`, `repo`, `pr` | Each review result an `aidrian pr review` or `aidrian pr await-review` call printed, with the `repo` and `pr` that result names itself. A result that names no repository writes none. A merge, and a review whose output went to a file, write none. |

A shell call that holds more than one draft create or printed review writes neither row, because its one output
cannot say which command did what.

`main_thread` is `false` when the host named an agent for the call. Such a row names nothing.

**What closes it.** A `draft_settled` row of the same session's main thread, later in the log, of the same repository
and pull request. Neither a merge nor a `dispatch` row closes it: a draft owes a review of that pull request, so a
merged draft costs at most one extra reminder.

**How the stop reads it.** `lib/dispatch-owed.mjs` `draftObligation` reads it over the same bounded window the
`dispatch_owed` reader uses, by the same rules: the newest open row of the session not yet told, a day at most, of this
checkout's repository. The stop hands it to the check as the turn's one draft. The send-back records it in the
[continuation object](hooks.md#the-continuation-object)'s `draft-<session>.json`, so the check names it once.
Only the note's entries of drafts still open count against its cap of eight, and an entry of a settled draft is dropped
at the next write, so drafts already reviewed never hold back the reminder for a new one.
A `draft_opened` row with no number makes the reader answer that its read failed (`unnumbered`) instead of reporting
that no draft is owed, and no `draft_settled` row clears it, since none can name it. That answer comes only when the
reader has no numbered draft to name: a numbered draft still owed in the same window is named instead, with no failed
read. The read fails open in the
same cases `dispatch_owed`'s does.

### `call_actions`: what a shell call did, for the merge hand-back check

The [PostToolUse hook for Bash](hooks.md#session-ledger) writes this row beside the draft rows, on the same hosts and
by the same `main_thread` rule. It is what the [merge hand-back check](hooks.md#merge-hand-back-check) reads there in
place of the transcript fold. It reads each call with `lib/transcript-actions.mjs` `shellActions`, which settles the
call exactly as the fold settles one (`callActions`), so both paths read the same actions from the same call.

| Row | Fields | Written for |
| --- | --- | --- |
| `call_actions` | `ts`, `session_id`, `main_thread`, `actions` | A shell call that yields at least one hand-back action, in the order the fold gives them: `{ kind: "gate", pr, path, plain?, route? }` for each verdict an `aidrian pr auto-merge` of the call printed, `{ kind: "filing", filing, pr, security, repo }` for an `aidrian pr file-residuals` or `file-findings`, `{ kind: "push" }` for a `git push` that updates a remote, and `{ kind: "merge", pr }` for each pull request a `gh pr merge` merged. |

The row names no repository, as the transcript path filters gates by none, so writing it asks git nothing. A call
that holds several of these, such as `gh pr merge 12 && gh pr merge 13`, writes them all in one row.

**Which exit credits what.** Gate verdicts are what the output printed, whatever the exit. A filing, a push and a
merge count only when the host reports the call's exit as zero (the adapter's `shellRun` `exitZero`). A filing and a
push also need a line whose exit shows each command ran and succeeded, as on the transcript path (`callActions`
requires `settlesEach`): one command, or commands joined by `&&` alone, with no `||`, pipe, substitution or background
`&`, so `aidrian pr file-residuals 12 --brief || true` credits no filing. A merge is read differently, by the whole
call's exit alone, so a fallback that succeeds, as in `gh pr merge 12 || echo failed`, credits the failed merge and
clears its refusal. On OpenCode that is the real exit, so
a call that exited nonzero, or that OpenCode saw not complete, credits none. Codex reports no exit, so there no filing, push or
merge is ever credited: a refusal or a route stays open until a later gate answer clears it, and can draw one
send-back the transcript path would not.

**How the stop reads it.** `lib/dispatch-owed.mjs` `handBackActions` reads it over the same bounded window the other
readers share, so a stop still reads the log once. It keeps rows of the stopping session's main thread, a day at most,
past the session's watermark, and drops a row whole when any action has a wrong shape: a route's fields become a
command the send-back recommends, so each is held to the grammar the gate's reader gives it. The stop hands the actions
to the check in log order. The settled stop that runs the check then writes where its read of the log stopped as the
watermark, the log file by its device, inode and birth time and the byte offset the read ended at, in the
[continuation object](hooks.md#the-continuation-object)'s `handback-<session>.json`, whatever the check answered, so a
row is judged once whether its report handed the refusal over or the stop sent it back, save where two stops of the
session overlap, below. A row is past the watermark
when it begins at or after that offset of that file, so the watermark follows the order rows were appended in, never
their stamps: the Bash hook stamps a row before it appends it, so a shell call paused in between can append a row
after the stop read the log with a time before, equal to or after any row that read held, and it is judged at the next
settled stop all the same, while it is still in `dispatch-log.jsonl` and in the last 512 KiB of it that a stop reads,
past its first row when the log is over 512 KiB, since a read that starts after the log's first byte drops a row that begins exactly there as if cut, and above the watermark of a log truncated in place that regrew past it before that read:
the stop reads that tail of the active log alone, so a row no stop read before the log rotated at `telemetry.maxMb` is
in the rotated part, and one pushed out of the tail is before the read, and neither is ever judged, a missed send-back
and never a false one. A stop takes the time a row must be fresh by after its read of the log, so a row appended while the
stop began is not read as future-dated. A watermark of another file, the log having rotated or been replaced since,
holds nothing of the log read, so every row of the window is past it. A watermark past the end of this stop's read in
the same file, written at or after the time this stop began its read, is taken as a later stop's of the same session
whose read went further:
two stops overlapped, and the older one judges nothing and writes no watermark, so it neither repeats those refusals nor moves the
watermark back. That catches the older stop only when the newer watermark is already written when it reads the note: a
newer stop that writes its watermark between the older one's read of the note and its write is overwritten, so the rows
between the two are judged once more at the next settled stop, a repeated send-back and never a missed one. The stop
reads the note against a time taken just before that read, so a watermark written after the stop's own clock is read as
written, not as future-dated and so none, save one written in that instant; and it judges the watermark against the file
and the time of its own read of the log, never the file now at the log's path, so a rotation after both reads undoes
nothing, while a rotation or truncation between the two reads can still let the older stop overwrite the newer
watermark. A watermark past the end of this
read that was written before the read began, or whose time is unknown, is a file truncated since, even one that grows back
past the offset after that short read: it is a reset, and every row of the window is past it. One that regrew to or past the offset before
the read ends past it, so the read takes it as the same file's watermark, and the fresh rows below it are skipped, a missed send-back. A note's time is its stop's clock after
that stop's read, so a pre-truncation note whose stop took it late, or in the same millisecond, is taken as newer. A file that reuses the inode
the watermark names, on a filesystem that records no birth time, reads as the same file: that needs the log to rotate
twice between two stops of the session, and rows below the offset are then taken as judged. The watermark retires the
whole batch, whatever the check reported. Every path refusal the report left out goes back in one reason, so none of
those is dropped. A filing route goes back only when no path refusal is missing, and then only the first, so any other
route in the batch is dropped unreported: with three routes outstanding, the stop reports the first and retires the
other two. A blank final message retires the rows unsent. A stop an earlier check sent back first, a stop a hook caused, and a stop
a background task holds judge nothing and leave the rows to the next settled stop, which judges them while they are
still in that tail of the active log, past its first row when the read starts after byte zero, and above the watermark of a log truncated in place that regrew past it before that read, so a continuation a hook caused can
finish unchecked, and its refusal shows only at a later settled stop, if one comes within the day. An unreadable
watermark reads as none, which judges the day's rows again once.

A row is filed in the project of the shell call's folder, which an OpenCode shell `workdir` can set to another
project's, while the stop reads the session folder's log, so a check run in another project is never sent back.

**It fails open.** Every failed read gives no actions and no send-back, and the reader names which failed:
`telemetry`, `not-a-file`, `unparsable` or `threw`. With `telemetry.enabled` off the row is never written, so on Codex
and OpenCode the merge hand-back check has nothing to read and is silent, as the draft half of the review-loop check is.

### `decision_made` and `decision_escalated`: when `resolve` answers

`aidrian decisions resolve` writes one row for each answer: `decision_made` under `decide`, `decision_escalated` under `ask`.
`--vocab` writes none.
`aidrian quorum route` and `aidrian quorum provisional` write the same row, with the same `key`, whenever they ask `resolve`'s question.

| Field | Meaning |
| --- | --- |
| `ts`, `session_id` | When, and in which session; `session_id` is `null` where the host names none. |
| `rule` | The rule that matched, as `resolve` prints it, such as `mode` or `escalate-doc`. |
| `domain`, `class` | As the command was asked. Either is `null` when the argument is no name, so free text stays out. |
| `key` | A hash of the question: its domain, class, answers, and docs, in that session, or on that day with no session id. |
| `past_pause` | `true` on a `decision_made` row that [full autonomy](config.md#the-decisions-pause) let past its domain's pause, and absent on every other. |

The row holds no reason, doc path, or doc text.
The log has no way to take a row back, so a repeated `resolve` writes a second row, with the same `key`, and the report counts one decision per `key`.

### `decision_confirmed` and `decision_overridden`: when the Human answers

`aidrian decisions set` and `undo` write one row once the doc changed: `decision_confirmed` for `set confirmed`,
and `decision_overridden` for `set rejected`, `set changed`, and `undo`.
`set changed` is the `decision-review` skill's Change: the Human's wording replaces the agent's, so the marker reads `confirmed`, and the row counts it as overridden.
A `set` that changes nothing, and an `undo` that refuses, write none.

| Field | Meaning |
| --- | --- |
| `ts`, `session_id` | When, and in which session. |
| `id`, `class`, `domain` | The decision, as its marker names it. |
| `action` | `confirmed`, `rejected`, `changed`, or `undo`. |
| `was` | The marker's status before: `unconfirmed`, `confirmed`, or `rejected`. |

A decision reviewed twice counts once, by its last answer in the window.

A row that cannot be written fails no command: `aidrian decisions` answers as it would with telemetry off.
Confined project-run issue sessions cannot write the dispatch log, so their decision rows are omitted.
The decision records remain with the change; the health report discloses this gap rather than recovering those counts.

### `rotate`: when the log rotates

Once the log reaches config.json `telemetry.maxMb`, the next hook moves it to `dispatch-log.1.jsonl`, replacing the file there,
and starts a new log with this row. `aidrian report` reads `dispatch-log.1.jsonl` first, then the log.

| Field | Meaning |
| --- | --- |
| `ts`, `session_id` | When; `session_id` is `null`. |
| `dropped` | `true` when an older `dispatch-log.1.jsonl` was replaced, so rows before the oldest one left are gone. |

## The report

```console
$ aidrian report --since 7d
Dispatch log /home/you/.local/state/aidrian/projects/notes-1a2b3c4d/dispatch-log.jsonl, since 7d; costs at today's list prices
Explore: 12 dispatches, 8% re-dispatched, median 88s and 85k tokens, $3.08 (logged $3.85), delivered 2 file / 9 chat / 0 missing
  11 runs, $0.28 a run, 1.40 tool calls per request that made one; 18% sent back: 1 background task, 1 handoff marker
  docs read: 1.5 docs and 13.0 KB a run; docs/knowledge/engineering/testing.md (11), docs/knowledge/engineering/code-style.md (5)
Sessions: 2, $42.10 estimated, main conversation and subagents together
Hook denies: 6 in 2 sessions
  git-amend: 4, by main 3, Explore 1; 1 agent run blocked 3 times or more for the same reason, an automatic lesson
    most often: `git commit --amend` rewrites the branch tip, and another agent working on this branch may already have built on it.
  agent-gates: 1, by aidrian:explorer 1
    most often: agents.explorer.deny has "WebFetch"
  main-checkout: 1, by main 1
    most often: this writes 'src/app.js', a tracked file in the main checkout.
```

`aidrian report agents` is the same view.

- **re-dispatched**: the share of dispatches that repeat a task already dispatched in the same session,
  `1 - distinct (session, description) / dispatches`. A high rate means agents are sent back to redo work.
- **median time and tokens**: time per dispatch, tokens per run from its last `stop` in the window.
  A resume replaces the earlier token count, even with a lower or unknown count. Never add snapshots.
- **cost**: the sum of the agent type's `stop` rows, [priced at today's list prices](#prices-at-report-time), as the
  title line says. Where that moves the agent type's cost by a cent or more, `(logged $X)` follows with the sum the rows logged.
  The session total already includes it; do not add them.
- **delivered**: how the agents' reports turned out: files that exist, chat only, or a named file that did not exist;
  `/ N pending` follows when a run's last stop left its handoff file waiting on a background task.
- **runs**: the subagents of that type that stopped, and the cost of each on average.
- **sent back**: the share of runs with any `stop` row whose `sent_back` is `true`, then each cause with the runs it
  sent back, over every `stop` row of each run, the most first, in the words of [send-back causes](hooks.md#send-back-causes):
  `background task`, `missing file`, `handoff file`, `handoff marker`, `test claim with no run`. A run sent back for two
  causes counts under each, and a run sent back for a background task whose last row ended counts once.
  A run sent back by a row written before `sent_back_for` counts as `cause not recorded`.
  A run that named a missing file before rows recorded `sent_back` is unknown: the share leaves it out, and a `Partial:` line counts it.
  `delivered` counts each run's last row, so a run that wrote the file on its second try shows there as `file`.
- **tool calls per request that made one**: as in [Sessions](#sessions), over the runs' own requests.
- **docs read**: how many knowledge docs a run opened, and their bytes, on average, then the five that agent type opened most.
  The averages leave out runs logged with doc reads off, and the bytes, runs logged before sizes.
- **Hook denies**: the `hook_deny` rows, per rule, most blocks first: the agents it blocked, the agent runs it blocked
  3 times or more for the same `reason`, which is when a block becomes an [automatic lesson](lessons.md#automatic-lessons),
  and the `reason` it logged most often. A time budget's refusal, which files no lesson, counts in the blocks and reasons
  but never in those runs. A rule an agent keeps hitting needs clearer words in that agent's instructions or in the rule's message.

`--since` takes `30m`, `24h`, `7d`, or a date such as `2026-10-01`; the default is `7d`.
A date is midnight UTC, and one that does not exist, such as `2026-02-31`, is an error.
Row times and day buckets, such as `Per day:`, are UTC too.
`--json` prints the same summary as one JSON object, with `rotated`, the path of the rotated part or `null`, `coverage`,
and `hook_denies` with every rule's agents and up to three reasons. Each agent type and `sessions` carry `cost_usd`, at
today's prices, and `cost_logged_usd`, as the rows logged; each agent type carries `sent_back_causes`, `[cause, runs]`
pairs; and `kept_logged` counts the `rows` that could not be priced again, with their `cost_usd`.

### Sessions

`aidrian report sessions` shows what sessions cost, and where: the main conversation or its subagents, which models, which effort.

```console
$ aidrian report sessions --since 7d
Sessions, from /home/you/.local/state/aidrian/projects/notes-1a2b3c4d/dispatch-log.jsonl, since 7d; costs at today's list prices
Not measured: a session on Codex and OpenCode writes no row, because its host keeps no transcript the harness can read; every figure here is of Claude Code sessions alone.
3 sessions, $10.50 estimated; 1 ended more than once, counted at the last end
Main conversation: $8.00 (80%), 2.0M tokens, 1.20 tool calls per request that made one
Subagents: $2.00 (20%), 1.1M tokens, 1.50 tool calls per request that made one
Cache writes: 500k tokens; 1-hour 400k (80%) at 2x the input price, 5-minute 100k at 1.25x
Per day:
  2026-10-28  1 session         $8.00
  2026-10-29  2 sessions        $2.50
Per model:
  claude-opus-5-5        $8.50  2.4M tokens
  claude-sonnet-5-5      $1.50  700k tokens
Per effort (the main conversation at its last request):
  high    1 session         $8.00
  medium  1 session         $2.00
  -       1 session         $0.50
Most costly sessions, top 3:
      $8.00  2026-10-28 18:30  0b6f3c2e-41d7-4a8e-9c1f-6d2b7e5a9f10  orchestrator, high, 95 min; main $6.00, subagents $2.00
      $2.00  2026-10-29 10:00  5d1a9e07-8c3b-4f62-a1d4-2e9b6c0f7a35  medium, 20 min; main $2.00, subagents $0.00
      $0.50  2026-10-29 11:00  9c44e1b8-2f6a-4d09-b7e3-5a8c1d3e6f27
```

- **Not measured** names the hosts whose sessions no figure here is of: a host that keeps no transcript the harness can read
  (`capabilities.transcripts`) writes no `session` row at all, so its sessions are missing from every count,
  and missing is not a measured zero. The line comes before any figure, and `No sessions yet.` never stands alone,
  because on such a host it would read as "this project ran none". It goes when every host writes a row.
  `--json` carries the same fact in `measured_hosts` and `unmeasured_hosts`, by host name.
  A session on such a host still writes `stop` rows for its subagents, marked `usage_missing`
  ([When the report is incomplete](#when-the-report-is-incomplete)), and its own usage is only on the host's own
  surfaces, such as the [OpenCode cockpit](providers/opencode.md#what-measures-a-session-on-opencode).
- **ended more than once**: a resumed session writes a row at each end; only its last row counts.
- **tool calls per request that made one**: 1.00 means every turn made one tool call at a time;
  a higher number means the agent batched independent calls into one turn, which saves a round trip each.
- **Cache writes**: a 1-hour write costs 2x the input price, a 5-minute write 1.25x. A large 1-hour share explains a cost that tokens alone do not.
- **Unpriced models** names models with usage excluded from estimates, including unsupported cache writes.
  Other rows for the same model can still contribute to the total.
  `--json` lists them in `unknown_models`.
- **Per effort**: `-` is a session whose main conversation recorded no level, such as one logged before the field existed.
- A session logged before the main and subagent split counts in the total, per day, and per effort; a `Partial:` line says how many.
- **Costs** are [at today's list prices](#prices-at-report-time). The total, the main conversation, the subagents,
  each day, model, and effort, and each of the most costly sessions show `logged $X` beside them where that moves them
  by a cent or more. A session that cannot be priced again
  keeps its logged cost, and a `Partial:` line counts those sessions and their dollars; another counts the sessions
  whose main and subagent lines keep a logged cost, which an older row with several models and no tokens per side does.

`--since` works as above; `--json` prints the same summary, with `cost_logged_usd` beside the total, each side, each
day, model, and effort, and each of the most costly sessions, and `kept_logged` and `sides_kept_logged`, each a count of `sessions` and their `cost_usd`.
`--prs` belongs to the default view and to `reviews`.

### Dispatches

`aidrian report dispatches` reconciles each dispatch of the window against what it left in the repository, rather than
against whether it is still alive. It answers the question a dispatcher cannot answer from its own turn: of the agents
it dispatched, which are holding work that nobody has landed.

```console
$ aidrian report dispatches --session ses_1a2b
Dispatches, from /home/you/.local/state/aidrian/projects/notes-1a2b3c4d/dispatch-log.jsonl, since 6h: 3 in session ses_1a2b
Not settled, worst first: 3
  1. aidrian-harness-mechanic "Worktree with no hooks" (ses_9f12), dispatched 2026-12-30T09:20:00.000Z, no stop row, quiet 4h03m: work only this worktree holds
     fix/hooks-refusal (github.com/you/notes): 1 commit the remote does not have, 9 behind the base branch
     pull request 1422 (github.com/you/notes): open, draft, 25 passed / 0 failed / 0 pending
  2. aidrian-harness-mechanic "Two writers in one worktree" (ses_9f13), dispatched 2026-12-30T09:21:00.000Z, no stop row, quiet 2h54m: pushed, and its pull request is still a draft
     fix/mutate-restore (github.com/you/notes): pushed, 9 behind the base branch
     pull request 1423 (github.com/you/notes): open, draft, 25 passed / 0 failed / 0 pending
  3. aidrian-harness-mechanic "Decider limits" (ses_9f14), dispatched 2026-12-30T09:22:00.000Z, no stop row, quiet 4h01m: no branch and no pull request recorded
Ended, with nothing left behind: 0
Worktrees holding work no dispatch above accounts for, from the branch each one was created for: 1
     fix/first-pass (github.com/you/notes): never pushed, 2 commits of its own
```

**What it joins.** The log's [`dispatch`](#dispatch-after-each-agent-tool-call) rows say which agent was dispatched, and
its [`stop`](#stop-when-a-subagent-ends) rows whether one ever ended. The session's
[pull request ledger](hooks.md#session-ledger) says which branch and which pull request that agent's own shell wrote,
under its `agentId`: a subagent's call carries its parent's session id, so a dispatcher's own ledger already holds its
dispatches' branches. Git then says what became of each branch and the forge what became of each pull request, a branch
with no recorded number included, since the adapter resolves a branch to its pull request
([`changesState`](providers/adding-a-host.md#adding-a-forge)) — so a draft opened by a call no row names still shows.
Every ref of every dispatch goes in **one** forge call. No transcript is read, and nothing is written: the worktree's
own status is read with `--no-optional-locks`, since the folder is another agent's live checkout.

**What ends a dispatch.** A `stop` row of its own place among its agent's turns, which the hook did not
[send it back](hooks.md#send-back-causes) at, or a call the host reported as finished, with a `completed` status or a
wall time. The oldest dispatch of an agent takes its oldest such stop, the next the next, and a dispatch past the last
stop has none: an agent with fewer stops than `dispatch` rows has at least that many turns no stop ended, and what a
dispatcher is waiting on is among them. An agent resumed by a message writes a `stop` row and no `dispatch` row
([`resumed`](#dispatch-after-each-agent-tool-call)), so an agent can hold more stops than dispatches, and a
**background** row, which a host writes at the launch, takes only a stop inside its own window. The three regions
differ: a stop at or before that launch ended a turn which was over before this one began, and is passed over and given
to no turn; one after it and before the agent's next row is this turn's; one at or beyond that row is left where it is,
for that turn to take, one agent running one turn at a time. Because a passed-over stop goes to nobody, which turns read
as unended is not fixed: a newer turn can hold its own stop while an older one reads as open.

**It is a count of rows, walked against one time each.** A host writes a foreground call's `dispatch` row once the call
is over, after its agent's own pushes, so that turn's own stop is older than its row by design and no time there is read
against it — and how many rows the hooks wrote is a fact no lateness changes. The one row a host writes at the launch is
a **background** one, and a stop stamped before such a row ended a turn that was over before this one began: the walk
passes over it and gives that row the next stop instead. That closes the case of the other row that writes a stop and no
dispatch, an agent sent a message, which ends a turn of its own and left a stop the count handed to the agent's next
dispatch — a resumed turn that then read as ended, at an `ended_at` before it was dispatched, under a line saying every
dispatch had ended. A background row's stop is bounded on the other side too, by the agent's next row, since one agent
runs one turn at a time: a row the hook wrote late enough for its own stop to precede it takes no stop at all rather than
the next turn's, and reads as a dispatch still open, which a dispatcher acts on by asking that agent rather than by
counting it done. A stop stamped in the same millisecond as a launch falls to neither turn, being as much the one ending
as the one starting. Both bounds only ever withhold a stop; neither moves one onto a turn that is older.
That upper bound is the next row's own time, which is a launch for a background row and the end of its call for a
foreground one, and the residual is there: where a foreground resume follows, a background row whose own stop was passed
over can take that call's stop, so `ended_at` names it for the turn before the one it ended. Both turns did end, and
which of them is still working — the reading a dispatcher acts on — is unchanged, since a foreground call the host
reported as finished ends its dispatch by that report alone.

**An agent, not a turn.** A resumed agent keeps its id and writes another `dispatch` row, and nothing in the log or the
ledger says which turn wrote a row: a host writes a foreground call's `dispatch` row when the call ends, after its
agent's own pushes, and gives a wall time for some calls and none for others, so no boundary read from those times
holds. Rather than guess one, this view reports each dispatch with everything its agent recorded and the stop its agent
reached. What that costs: an agent dispatched more than once has its turns share their artifacts, so one turn's draft
shows under another. Which turn *ended* is not shared: a stop belongs to the turn of its own place, so a resumed turn
with no stop of its own is never counted as settled. What it buys is that no turn's own work is left out,
which is the half that settles a dispatch — and the lines of such turns differ only in their task and their time, which
a reader of a report about unlanded work loses nothing by seeing twice.

**The state of each dispatch**, worst first: `unpushed`, a branch holding commits the remote does not have or a worktree
holding uncommitted work; `unknown`, an artifact of its own that could not be read; `draft`, everything pushed and an
open pull request still a draft; `none`, no branch and no pull request in the ledger; `pushed`, anything else. Whether a stop
row ended it is a field of its own, not a state: an agent that reported and left a commit in its worktree is the same
unlanded work as one that never reported, so both are listed. A dispatch is **settled**, and only counted, when a stop
row ended it and its state is `none` or `pushed`. Ties are broken by a dispatch with no stop row first, then by the
longest quiet: the age of the last row the dispatch wrote, which is never a reading of whether it runs.

**The worktrees line** holds the checkouts of this repository git lists now, the main checkout among them, by the branch
each one is on, that hold unpushed commits or uncommitted work and that no dispatch above names: the ledger records a
branch from its first push or a `gh pr` call, so an agent that created a worktree, committed, and stopped before pushing
leaves no row of its own, and this is the one line its work shows in. It is git's own list, so a checkout made by any
means is read, and one removed and made again elsewhere is read where it is now. The same list says where a dispatch's
own branch is read: **a status is read only in a checkout git lists for that very branch**, never in the folder a ledger
row named, which a worktree removed, moved or switched to another task no longer is, and reading a status there would
show another branch's work as this one's. A checkout on no branch, as a detached one is, carries nothing to compare with
a remote and is in no line; the report counts those under a `Partial:` line rather than leaving the gap unsaid. Which dispatch a checkout belongs to is not knowable from it,
which is why they sit under the list rather than in it, and the repository has only one `origin`, so no line names it.
A branch whose work is all pushed is in no line at all; one git could not read keeps a line, since a read that failed
is no reading of a clean tree. The worst 10 are named, by uncommitted work and then by commits no remote has, and the
line counts them all.

- `--session ID` reads one session's dispatches, as a dispatcher reads its own; with none, every session's in the
  window, and the line counts them. `--since` is `6h` by default, the hours a dispatcher's own turn covers, and the
  newest 64 dispatches are read, with a `Partial:` line for the rest.
- A dispatch whose dispatcher was a subagent is left out: those are that subagent's to reconcile. A `dispatch` row
  written before `main_thread` existed carries none and stays.
- A branch is compared with **the remote it pushes to**, by name, as the configuration states it:
  `branch.<name>.pushRemote`, then `remote.pushDefault`, then the branch's own `branch.<name>.remote`, then `origin`.
  In a triangular setup a branch fetches from one remote and pushes to another, and whether work left this machine is a
  question about where it goes. The name is read from the configuration rather than from `<branch>@{push}`, which
  answers the same `128` for a branch with no destination, a destination whose tracking ref was never fetched, and a
  branch this checkout no longer holds. Whether that remote's own repository, as `git remote get-url --push` gives it,
  is the one the ledger row recorded the push to is what decides a foreign artifact, whether or not a branch of that
  name is still here: a branch that pushes elsewhere has its commits unread rather than counted against a ref that
  answers for another repository, and one whose destination could not be read is unread for that reason instead, never
  reported as another repository's; a setting git did not answer for is unread too, and no lower setting stands in for
  it. **Which branch the push lands on** is read from the configuration too: the branch's own name under the values of
  `push.default` that push by name, git's own default among them, and `branch.<name>.merge` under `upstream` and
  `tracking`, which push to the branch whose changes this one integrates and whose name may differ. Under those two the
  upstream is that branch at `branch.<name>.remote`, never at the push remote, and git refuses a push to any other
  remote outright, so where the two differ nothing is pushed at all and the ref of that name under the push remote —
  which may hold everything — answers for another branch: the landing branch is left unread. So it is where
  `branch.<name>.merge` holds several values, another push git refuses, which is why that setting is read whole and
  NUL-terminated rather than by the last value `--get` answers with: an empty value is one of git's, and a line-by-line
  read that dropped it would resolve an upstream git calls ambiguous. A remote that maps
  its branches by a refspec of its own, `remote.<name>.push`, has its ref left alone, since this view applies no
  refspec, while its repository is read all the same, so the artifact is still judged foreign or not. So is
  a remote whose `remote.<name>.fetch` maps `refs/heads/*` outside the tracking namespace of its own name, or nowhere,
  since that mapping is what decides which ref a push shows up in; a destination branch no configuration resolves, as
  under `nothing`; and a read of any of those that gave no answer — which reaches a branch this checkout no longer
  holds as well, since such a branch never reaches the remote reads.
  A branch from the worktree list carries no repository of its own, so its destination answers for it as it is.
  Each of these settings that is the repository's own, `push.default` and `remote.pushDefault`, or one remote's, its
  push refspec, its fetch mapping and its push URL, is read once for the whole report rather than once a branch.
- An artifact keeps its repository: two repositories hold branches of one name and a pull request number is a
  repository's own, so each is named with its repository, and a pull request a branch resolved to is named by the
  repository the forge answered with, which for a fork's branch is the parent. A foreign branch keeps its local facts —
  the branch here, and its checkout's own state — and the view never settles such a dispatch.
- A branch's line carries every fact the readers confirmed beside the reads that failed, so a checkout whose status
  came back dirty says so even where the commit counts did not answer, and `git did not answer for the rest` closes
  such a line.
- Every text a row carries — a description, an agent type, an id — is printed without the characters no display text
  keeps, so a newline or an escape sequence in one cannot forge a row of this report.
- A branch's lookup carries the `rank` its asking row's kind gives it, an open pull request first for a `gh pr` call
  and the token user's own for a push, and that rank is part of what is asked: a push and a later `gh pr` call of one
  branch each get their own answer, in the one call, while the branch itself keeps one line of git facts.
- `--json` prints `session`, `sessions`, `dispatches`, each with its `state`, `ended`, `ended_at`, `quiet_ms`,
  `ledger_read`, `branches` and `changes`, then `worktrees`, `detached`, `cut` and `unread`.

**Its limits.** A read that fails answers nothing, never an empty value: a ledger that cannot be read leaves every
dispatch of that session `unknown` rather than "no branch and no pull request recorded", a branch git says nothing about
never reads as pushed, a commit count or a worktree status git did not answer leaves that dispatch unsettled, a forge
call that fails leaves every pull request unread rather than not a draft, and `unread` and the `Partial:` line name each
kind of read the view has none from. A branch the forge resolves to no pull request is a branch without one, which is no
failure: only the call failing is, and a ref the adapter's own cap left out of the call is unread rather than answered.
Every time a row carries is printed in the form this view parsed it, since `Date.parse` takes some strings holding a
newline. The ledger carries only what its own writer could record
([Session ledger](hooks.md#session-ledger)), so an agent that pushed in a way no row names has no branch here, and a
dispatch on a host that writes no `dispatch` rows, as [Codex](providers/codex.md) writes none, is in no view at all.
A branch whose pull request was squash-merged keeps commits origin's own branch does not have, so it reads as
`unpushed` until it is cleaned up; its pull request line says `merged` beside it.
Five residuals stay here, beside the one the count rule above names for itself. A forge answer that resolved some refs
and left others out of its data reaches this view as the same `null` a branch with no pull request gives, so such a
branch's draft state reads as none rather than unread; telling the two apart is the adapter's to do, in the call that
keeps the partial answer. A branch checked out in two places at once, which git takes only with a forced checkout, is
read in one of them, so work in the other is not read. A remote whose fetch and push URLs name different repositories
has one tracking ref for both, which a fetch can fill from the fetch repository, so a commit counted as pushed may sit
in that one rather than where the branch pushes; reading that apart needs the network, which no view here touches.
A branch of another repository whose name a checkout here also carries has that checkout's state read for it, since git
lists checkouts by branch name and no repository.
And the ledger drops a row whose fields another row of the last minute holds, by a key that leaves the agent out
([Session ledger](hooks.md#session-ledger)), so an artifact two agents recorded from one folder belongs to whichever row
survived — the work still shows under that agent's dispatch or in the worktrees line, and what can go unseen is a fully
pushed branch whose only row was suppressed and whose pull request is still a draft.

### When the report is incomplete

Every view says so under its first line, and `--json` carries the same facts in `coverage`:

```console
$ aidrian report docs
Knowledge docs read, from /home/you/.local/state/aidrian/projects/notes-1a2b3c4d/dispatch-log.jsonl, since 7d
Doc reads are off (telemetry.docReads is false): new rows do not record them.
Partial: 4 agent and session rows in the window were written with doc reads off.
Partial: the log starts at 2026-10-27T09:12:44.000Z; older rows were rotated out at telemetry.maxMb.
```

| Line | `coverage` field | When |
| --- | --- | --- |
| Telemetry is off | `enabled: false` | config.json or `.aidrian.local.json` sets `telemetry.enabled` to `false` now. |
| Doc reads are off | `doc_reads: false` | The same for `telemetry.docReads`. |
| Hook denies are off | `hook_denies: false` | The same for `telemetry.hookDenies`; only the default and health views say it. |
| Partial: rows written with doc reads off | `rows_without_doc_reads` | Agent and session rows in the window that hold `docs_read: null`. |
| Partial: runs named a missing file | `runs_without_send_back` | `stop` rows with `delivered: missing`, no `sent_back`; default and health views only. |
| Partial: the log starts at | `rotated_out_before` | Rotation dropped rows, and the window starts before the oldest row left. |

`coverage.runs_without_usage` and each agent's `runs_without_usage` count marked stops, using the last stop per run
in the window. They count toward runs, delivery and send-backs, but not `kept_logged`, costs,
tool counts or doc samples in the agent, docs and health views. Numeric subtotals sum measured runs only.
The text labels mixed costs partial and shows unknown when none are measured. Rates and averages without
a sample are `null`. Session costs and review counts are independent.

**JSON compatibility:** In `aidrian report --json`, per-agent `cost_usd` and `cost_logged_usd` now
return `null` instead of `0` when the agent has stopped runs but every latest stop has `usage_missing: true`.
This includes older marked stops and runs with a token total alone. Treat `null` as unknown, not free.
Measured zero, older unmarked zero and dispatches with no stops still return numeric zero.
Mixed groups still report the measured subtotal.

`coverage.runs_without_tokens` and each agent's `runs_without_tokens` count runs omitted from the
token median. For example, a single child with `child_token_total: 96` shows `96 tokens, cost unknown`:
one run without usage, none without tokens.

The default view also says `Partial: N agent runs were logged before tool counts` when some `stop` rows have no tool counts:
its tool calls per request leave those runs out. It says `Partial: N agent and session rows were logged without the
tokens to price them again` when some rows keep their logged cost ([Prices at report time](#prices-at-report-time)),
with those rows' dollars; `--json` has them in `kept_logged`.
A time when telemetry was off leaves no rows at all, so no report can tell that it happened,
and blocks from before this plugin logged `hook_deny` rows are not in the log either.

### Reviews

`aidrian report reviews` reads the last 20 merged pull requests through `gh`, and the log only for its extra-rounds line, and shows how the review bot,
config.json `github.reviewer`, did on them. `gh` runs in the project's folder, so `--project` reads that project's repository.

```console
$ aidrian report reviews --prs 4
Review rounds by chatgpt-codex-connector[bot] on 3 of the last 4 merged pull requests: 33% clean on the first pass, 2.7 rounds on average, 1 needed 5 or more
Partial: 1 pull request had more than 100 reviews or comments in one review; the counts stop at 100.
Findings: 10 in 8 rounds, 1.3 a round; round 1 2, round 2 4, round 3 1, round 4+ 3
Late findings, from round 2 on: 8 (80%); 3 of 4 checked sat on a line already there at the first review (75%); not checked: 1 file-level, 1 on a deleted line, 1 after a rebase, 1 commit gone
Most rounds: #4 6, #1 2
```

- **Review rounds**: a round is one formal review by the bot. A pull request it answered with only its 👍 passed clean,
  in 0 rounds; one it never answered is left out.
- **Findings**: the top-level comments in the bot's reviews, per round. Replies are not findings.
- **Late findings**: the findings from round 2 on, and how many sat on a line that was already there when the bot first reviewed:
  it could have found them then. GitHub's compare of the first review's commit with the finding's commit decides:
  a line it does not add since was there. A finding is not checked when it is on the whole file or on a deleted line,
  when the branch was rebased or force-pushed between the two reviews, when gh cannot read the compare, or when the compare is too large.
- **Most rounds**: up to five pull requests, most rounds first.
- **Extra rounds**: from the log's `review_extension` rows since `--since` (7d by default), each pull request's check at
  the cap counted once, by its last decision: how many carried red flags, with each flag, and how many of those were granted all the same;
  stopped by the judge or at the ceiling (or, in rows from older versions, by the signals); granted, and how many by the Human; denied; or still waiting. The line is left out when no check ran.

`--prs N` sets how many merged pull requests to read. `--since` keeps those merged since then, at most N, and says so when N cut the list short;
without `--since` the view takes the last N, whatever their age. `--json` prints `rounds`, every pull request with its findings per round,
`null` where gh could not read them, the totals, and `extensions`, the extra-rounds counts: `checks`, `over_flags`, `granted_over_flags`, `signals` by flag, and one count per decision. It needs `gh`, and makes one call per answered pull request and one per later commit
with a late finding.

`aidrian report --since 7d --prs N` keeps the form the view grew from: the default view, then the reviews of the last N merged pull requests.
Its `--since` applies to the log only, and its `--json` holds the reviews under `reviews`.

### Findings

`aidrian report findings` reads the review manifests in `<state>/reviews/` and shows, per review specialist,
how often its findings turned out right. It reads no log and calls no forge.

```console
$ aidrian report findings
Review manifests /home/you/.local/state/aidrian/projects/notes-1a2b3c4d/reviews: 12 pull requests
code-reviewer: 31 findings, precision 82% of 22 settled (18 resolved, 4 dismissed), 9 unsettled
security-engineer: 6 findings, precision 100% of 3 settled (3 resolved, 0 dismissed), 3 unsettled
critic: 4 findings, precision unknown, nothing settled (0 resolved, 0 dismissed), 4 unsettled
```

- **resolved**: a fix that a later review round confirmed, with its fix `commit`. **dismissed**: a finding the Human judged wrong.
  Before `dismissed` existed, a dispute the Human settled with no change was `resolved` too, and has no fix commit,
  so a `resolved` finding without a `commit` counts as unsettled, never as a confirmed fix.
  These are the only settled outcomes ([the manifest's outcomes](../plugins/aidrian/skills/pr-review/references/manifest.md#outcomes)).
- **precision**: resolved / (resolved + dismissed). A finding still `open`, `fixed`, `disputed`, `follow_up`, or any other status is unsettled.
- A finding two agents raised counts for each of them.
- Manifests hold no times of their own, so `--since` keeps those modified since then; with no `--since`, it reads every one.
  `--prs` does not apply. An unreadable manifest, one with a finding that is not an object, or a reviews folder that
  cannot be read is named on an `Unreadable:` line, never skipped silently; a missing folder is no history.
- `--json` prints `dir`, `since`, `pull_requests`, `unreadable`, and `specialists`, each with its counts and `precision`, `null` while nothing is settled.

### Doc reads

`aidrian report docs` answers three questions about the knowledge docs in one view:
what the `always` docs cost every agent, which docs cost agents the most context, and which indexed docs nobody reads.

```console
$ aidrian report docs --since 30d
Knowledge docs read, from /home/you/.local/state/aidrian/projects/notes-1a2b3c4d/dispatch-log.jsonl, since 30d
Always docs: 4710 of 16384 bytes, read by every session and subagent (engineering 4710, product 0)
89 reads of 6 docs, 1909.6 KB in all, by 4 readers: Explore, code-reviewer, main, planner
Most bytes read (reads × size), top 6:
     23 ×   53.4 KB = 1228.2 KB  docs/knowledge/engineering/booking-status.md  (Explore, code-reviewer)
      3 ×   96.0 KB =  288.0 KB  docs/knowledge/plans/sharing-v2-plan.md  (planner)
     32 ×    4.6 KB =  147.2 KB  docs/knowledge/engineering/working-agreement.md  (Explore, code-reviewer, main, planner)
     14 ×    9.8 KB =  137.2 KB  docs/knowledge/engineering/testing.md  (code-reviewer)
     14 ×    7.1 KB =   99.4 KB  docs/knowledge/engineering/code-style.md  (code-reviewer)
      3 ×    3.2 KB =    9.6 KB  docs/knowledge/product/product-rules.md  (planner)
Read by the most readers:
  4 of 4  docs/knowledge/engineering/working-agreement.md
  2 of 4  docs/knowledge/engineering/booking-status.md
Indexed docs never read since 30d, 2:
     12.3 KB  docs/knowledge/engineering/issue-tracker.md
      2.0 KB  docs/knowledge/product/sharing.md
```

- **Always docs**: the bytes of every bucket's `always` docs against config.json `knowledge.budgets.alwaysBytes`,
  the same numbers [`aidrian check`](config.md#knowledge-budgets) prints. It is the size on disk now, not from the log.
- **reads × size**: how many times a doc was read, its size, and the two multiplied: the context it took. The ten largest are listed.
- **readers**: the agent types that read the doc, and `main` for the main conversation.
  A subagent counts once, even when it was sent back; a session counts its main conversation once.
- **Read by the most readers**: up to five docs that more than one reader opened.
  A doc that every reader opens costs as much as an `always` doc, so keep it as short as one.
- `?` marks a doc whose reads were all logged before sizes were.
- **Indexed docs never read**: the docs the knowledge index lists that no agent or main conversation read in the window,
  in index order, at most 20. The warning separates missing tokens from missing cost, requests, tool calls and doc reads.
  Unread claims then apply only to measured rows. With no measured rows and missing usage, doc reads are unknown.
  The text leaves out the list whenever no row in the window recorded doc reads.

`--since` works as above; `--json` prints every doc, not only the top ten, with the totals, `always`, and every unread doc in `never_read`.

### Health

`aidrian report health` puts the agents, docs, sessions, and reviews views and the lesson inbox on one page,
and judges each signal against a threshold,
so that the `harness-health` skill can say what to fix first.
Its window is the last 30 days unless `--since` sets another, because each signal needs a sample.

```console
$ aidrian report health
Harness health, from /home/you/.local/state/aidrian/projects/notes-1a2b3c4d/dispatch-log.jsonl, since 30d
Problems, worst first: 5
  1. 1 P1 lesson open: each blocked or lost work. Fix: lesson-triage.
  2. aidrian:explorer: 25% of 8 dispatches repeated a task already dispatched in the same session, over 20%. Fix: agent-prompt.
  3. The git-amend rule blocked 6 calls in 10 sessions, 5 or more: by main 6; most often: `git commit --amend` rewrites the branch tip. Fix: deny-rule.
  4. docs/knowledge/engineering/code-style.md takes 54% of the 206.6 KB of knowledge docs read, over 50%: 16 reads of 6.9 KB. Fix: split-doc.
  5. 5 tagged docs never read in 26 rows with doc reads: docs/knowledge/engineering/issue-tracker.md, docs/knowledge/engineering/branches-and-reviews.md, docs/knowledge/engineering/docs-ownership.md, and 2 more. Fix: split-doc.
Signals; n is the sample, and a signal under 5 (telemetry.health.minSample) is not judged:
  Knowledge budget: ok; always docs 479 of 16384 bytes, 0 of 8 indexed docs tagged and over 24576 bytes
  Doc reads: problem (n=26 rows); most bytes read: docs/knowledge/engineering/code-style.md 54%, docs/knowledge/engineering/testing.md 46% of 206.6 KB (over 50% is a problem); 6 indexed docs never read, 5 of them tagged
  Agents: problem (thresholds: 20% re-dispatched, 10% sent back)
    aidrian:code-reviewer: 0% re-dispatched (n=6), 0% sent back (n=6)
    aidrian:explorer: 25% re-dispatched (n=8), 0% sent back (n=8)
    aidrian:planning-agent: re-dispatched not enough data (n=2, needs 5), sent back not enough data (n=2, needs 5)
  Reviews: not enough data; rounds not enough data (n=0, needs 5 reviewed); late findings not enough data (n=0, needs 5 checked)
  Drafts: ok; 3 orchestrator or autopilot sessions opened a draft pull request, 0 with no review round
  Hook denies: problem (n=10 sessions); 6 blocks: git-amend 6 (5 or more by one rule is a hot spot)
  Decisions: not enough data (n=2, needs 5 reviewed); 4 made alone, 7 escalated (20% overridden or more is a problem)
    Coverage: dispatch-log only; counts omit decisions made in confined project-run issue sessions, including decisions past a pause, because those sessions cannot write the dispatch log.
  Session cost: ok (n=5 sessions a half); 10 sessions, $22.50; $2.50 a session in the newer half against $2.00, up 25% (threshold 50%)
  Model prices: ok; 4 models in the window, 0 without a price row of its own; every table read within 60 days
  Lessons: problem; 2 open, 1 P1, the oldest 6 days; 0 fixes in the window, 0 recurred
```

Each signal names its sample and is judged by config.json [`telemetry.health`](config.md#health-thresholds), the knowledge budgets, and the lesson limits:

- **Knowledge budget**, over the indexed docs: a problem when the `always` docs pass `knowledge.budgets.alwaysBytes`,
  or a tagged doc passes `taggedDocBytes`. Fix: `split-doc`.
- **Doc reads**, over the agent and session rows that recorded doc reads: a problem when the doc with the most bytes read
  takes over `topDocPercent` of them, of two docs read or more, or when a tagged doc was never read. Fix: `split-doc`.
  With missing usage, the unread count covers only measured rows. Without any measured rows, the signal reports
  unknown reads rather than zero unread docs.
- **Agents**, per agent type, over its dispatches and its runs with a known send-back: a problem when over `redispatchPercent`
  of its dispatches repeat a task, or the stop hook sent back over `sentBackPercent` of those runs. Fix: `agent-prompt`.
  The signal names the leading [send-back cause](hooks.md#send-back-causes), as `most often background task` and in
  `--json` as `leading`, and the problem's summary names it with its check and its `cause` field holds it.
  The problem takes the lesson of that cause, the key the [send-back causes table](hooks.md#send-back-causes) gives it,
  so a fix for one cause is never judged by another: `background` is `idle-with-children:<agent>`, in the plugin's inbox
  whatever the agent; `missing_file`, `handoff`, `marker`, and `evidence` are `sent-back:<cause>:<agent>`, in the
  plugin's inbox for one of this plugin's agents in any host's spelling and the project's for any other, as for an
  `aidrian-<name>` ID the project defines itself ([send-back causes](hooks.md#send-back-causes)); a cause not
  recorded is `delivery-check:<agent>`. A lesson of a Codex or OpenCode plugin agent, `aidrian-<name>`, that an earlier
  plugin filed in the project's inbox still holds its problem there while the plugin's inbox holds none.
  Each problem carries one cause's lesson, so that cause's own share of the runs, not the agent's combined share, must be
  over `sentBackPercent` and is the problem's `value`, rounded for display, by whose unrounded share it ranks:
  the leading cause's problem, whose summary gives
  both shares, and each other recorded cause's, whose summary ends `while another cause leads`. An agent over the
  threshold only in its combined share, with no one cause over it, shows `problem` on the signal and offers no lesson.
  Lessons filed before each cause had its own key keep matching the causes they stood for:

  | Old key | Causes it covers |
  | --- | --- |
  | `delivery-check:<agent>` | `missing_file`, `handoff`, `marker`, `evidence`, and a cause not recorded |
  | `idle-with-children:<agent>` | `background` |

  When the inbox holds a lesson under `delivery-check:<agent>` and none under a cause's own key, that cause's problem
  takes the old key as its `lesson.key`, so a capture joins that lesson; two causes that both reach it make one problem.
- **Reviews**, over the reviewed pull requests merged in the window and the late findings checked: a problem when a pull request
  takes over `reviewRounds` rounds on average, or over `lateFindingPercent` of late findings sit on a line already reviewed.
  Fix: `round-cap`.
- **Drafts**, over the sessions that opened a draft pull request and ran the `orchestrator`, as their `--agent` or as the
  dispatcher of one of their dispatches, or the `autopilot` skill: a problem when one of them ran no review round.
  Both flows end in a review loop, so such a session skipped it. The summary names up to three. Fix: `review-loop`.
- **Hook denies**, over the sessions with a row in the window: a problem when one rule blocked `denyHotSpot` calls or more.
  Fix: `deny-rule`.
- **Decisions**, over the decisions the Human reviewed in the window, with a `decision_confirmed` or `decision_overridden` row:
  a problem when `decisionOverridePercent` of them or more were overridden, over at least `decisionMinSample`, which stands in for `minSample` here.
  The line also counts the decisions made alone, with those made past a domain's pause under full autonomy, and escalated. Fix: `decision-authority`.
  These counts come only from the dispatch log. An always-present coverage line says they omit decisions made in confined
  project-run issue sessions, including decisions past a pause, because those sessions cannot write the log.
  The omission applies even with zero rows or not enough data: zero logged decisions is not proof of no decisions.
  In `--json`, `signals.decisions.coverage` is
  `{"source":"dispatch-log","excludes":["confined-issue-session-decisions"]}` for every decision status,
  separate from the top-level host telemetry `coverage`. Neither output estimates the omitted count.
- **Session cost**, over each half of the window's sessions, in the order they ended, each [at today's list prices](#prices-at-report-time),
  so a price change between the halves is no rise: a problem when the newer half costs over `costRisePercent` more a
  session than the older half. Only the sessions priced at today's tables compare: one that keeps the price it logged
  is left out of the halves, the sample, and the most costly session, and the line counts it, as `--json` does in
  `kept_logged`. A session repriced with any model omitted also stays out of the comparison and the most costly
  session, counted separately as `incomplete`. The session count and total still include all sessions and the
  priced portion of each incomplete estimate. Fix: `cost`.
- **Model prices**, over the models the window's `session` and `stop` rows ran, priced by the tables as they are now:
  a problem when a model has no [price row](#model-prices) of its own, so a family's fallback row priced it or none did.
  A table that holds a row read over 60 days ago is a problem only in a checkout of the plugin's own repository,
  the project id that receives the [plugin's lessons](lessons.md#the-plugins-inbox), since only its maintainer reads the pages again.
  In any other project the line names the table and its read date, `(the plugin's to update; not a problem here)`,
  and `--json` shows `stale_ranked: false`. Its lessons target the plugin. Fix: `prices`.
- **Lessons**, over the open lessons in the project's inbox: a problem when a P1 is open, a fix resolved in the window recurred,
  or the inbox passes `lessons.maxOpen` or `lessons.maxAgeDays`. Fix: `lesson-triage`.

- **not enough data**: the sample is under `telemetry.health.minSample`. Such a signal is never a problem, whatever its rate:
  3 of 4 is not a trend. The knowledge budget, the drafts, and the lessons are sizes and counts, not rates, so no minimum applies;
  the budget says not enough data only when nothing is indexed, and the drafts when no such session opened a draft.
  A `session` row written before it recorded `drafts_opened` is left out of the drafts.
- **unknown**: a run that named a missing file before `stop` rows recorded `sent_back`. The share sent back and its sample leave it out,
  the agent's line counts it as `N unknown`, and a `Partial:` line under the title counts them all.
- **unavailable**: the reviews when `gh` cannot answer, and the hook denies while `telemetry.hookDenies` is off.
- **Problems** are ranked by kind: a P1 lesson; a draft no review round saw; the knowledge budget; an agent re-dispatched, then sent back;
  review rounds, then late findings; decisions the Human overrides; a hook-deny hot spot; a fix that recurred; rising cost; a model without its own price row, then a stale price table;
  the doc with the most bytes read; tagged docs nobody read; the lesson backlog.
  Within a kind, the one furthest over its threshold comes first, by its unrounded rate, so two rates the view shows alike still rank apart.
- **Fix** names a row of the `harness-health` skill's fix table, which says what to do and who does it. A test holds the two lists equal.

`--prs N` reads at most N pull requests merged in the window, 20 by default, through `gh` as the reviews view does.
`--json` prints `problems`, each with `kind`, `fix`, `subject` (the agent, doc, or rule, or `null`),
`cause` (on a `sent-back` problem only, its send-back cause), `value`, `threshold`,
`sample` (`n` and what it counts), `summary`, `lesson` (the `tier`, `kind`, `target`, and `key` for `aidrian lesson add`,
or `null` when the problem is a lesson already), `resolved`, and `since_resolution`; `signals`, every signal with its `status`
(`ok`, `problem`, `not_enough_data`, or `unavailable`) and its numbers; `thresholds`; and `coverage`, as the other views print it.
When a resolved lesson holds the problem's `lesson.key`, in the [plugin's inbox](lessons.md#the-plugins-inbox) when its
`lesson.target` is `plugin` and in the project's otherwise, `resolved` names it (`id`, `at`, `outcome`) and `since_resolution`
judges the same problem on the rows dated after that resolution alone, as `n` and `status`: the window can hold the failures
that led to the fix, which say nothing about whether it held. A sent-back problem is judged there by the causes its
`lesson.key` covers alone, as the table above gives them, over every run of the agent since the resolution, whether
it falls in the window or before it, so its verdict is the same wherever the window starts and whichever cause leads;
the log's retention bounds those runs. A resolved cause that the runs since its resolution put over `sentBackPercent`
again is a `sent-back` problem even when another cause leads the window and no problem carries it, with `resolved`
and `since_resolution` set and a summary that names the resolution's date.
For any other problem, a resolution before the window leaves the problem as judged,
and the reviews cannot be split by time, so after a resolution inside the window they are `unavailable`. Both are `null`
when no resolved lesson holds the key.
Every verdict compares unrounded numbers; the page rounds only what it prints, to a tenth of a percent where a whole one
would read as the threshold, and a cost under ten cents to two significant digits.

## Model prices

Each host adapter owns its models' prices as data, `modelPrices` in `lib/hosts/<host>.mjs`; Claude Code's are in
`lib/hosts/claude-code-prices.mjs`. `lib/model-prices.mjs` reads every host's table and does the lookup and the math,
assuming no host. A table has:

- `models`: the model ids the host's model choices name today. A test fails when one has no row of its own,
  or when a model choice names none of them.
- `rows`: `{ match, input, output, cacheRead?, over?, source, readOn }`, USD per million tokens from the page `source`, read on `readOn`.
  `match` is a version, such as `opus-4-1`, and matches a model id where that version ends: at its end, before a date
  (`-20250805`), before a hyphen and a non-digit (`-latest`, `-v1`), or before any character but a hyphen or a digit (`[1m]`, `@`).
  A dot followed by a digit continues the version. For example, `openrouter/anthropic/claude-opus-4.6`
  uses the `opus-4-6` row. Version lookup ignores the provider path and `#variant`; reports keep the full key.
  A row with `exactIdentity: true` instead matches the entire provider/model except `#variant`, before version lookup.
  It never participates in version or family matching.
  So `opus-4` never prices `opus-4-5`, and an alias that adds a digit, such as `claude-opus-4-0`, needs a row of its own.
  `cacheRead` is a cache hit's multiple of the input rate, 0.1 unless set; cache writes cost 1.25x (5 minutes) and 2x (1 hour).
  With `cacheWrites: false`, any write makes that model's usage in the row unpriced, even without a tier split.
  A session excludes that model from both the main and subagent estimates even if only one side wrote to the cache.
  Token counts remain intact. Other models still count. Sessions and health name the affected model.
  `over` is the price of a request whose prompt, cache reads and writes included, is over `over.prompt` tokens.
  A row with `fallback: true` prices a family's model that no row of its own names, at the family's newest price, and
  flags it, so `aidrian report health` names the model. A row with `unconfirmed` is a retired price the page no longer lists.
  A retired model keeps such a row, so the newer family price of a fallback row never re-prices it.

[OpenCode](providers/opencode.md#historical-price-estimates) supplies two qualified Standard prices.
Codex has no prices yet: nothing reads its transcripts, so its sessions have no cost. A model no table prices costs $0
and is named as unpriced. The repository's `model-prices` skill says how a maintainer reads the price pages and updates the rows.

### Prices at report time

A row's `cost_usd` is priced when the row is written, so a row from before a price change holds the old price.
Every report view prices each row again from its tokens, at the tables as they are when the report runs
(`rowCostUsd` in `lib/model-prices.mjs`), and keeps `cost_usd` as the cost the row logged:

- A row with `tokens_by_model` is priced per model, the `over` part of each at its row's `over` rates. An empty one,
  such as a session's side that made no request, costs $0.
- A row without it that names one model is priced from its summed `tokens`, as that model.
- A row that names several models and has no `tokens_by_model` keeps its logged cost, since which model sent which
  token is unknown; so do a session's sides that have no `tokens_by_model` of their own when the session names several
  models. So does a row whose model's price row has an `over` tier, from tokens that do not say which part was over it,
  and a row that names models and holds no tokens. A `Partial:` line counts the rows that keep their logged cost, with their dollars.
- A row that names no model, as the oldest rows, keeps the cost it logged, counted as such; one that logged $0 costs $0.

A cost a row keeps is never mixed with today's prices where they are compared: the health view's cost trend leaves it out.

The `over` part is split when the row is written, at the `over.prompt` its price row had then, which the row keeps as
`over_prompt`. Tokens cannot be split again, so a model whose price row has a tier today is priced again only when its
`over_prompt` is that tier's `over.prompt`; a tier a later table adds or moves keeps the logged cost of an older row,
counted in the `Partial:` line. A table that drops a tier prices every token at the one rate.

## Limits

- **Claude Code only**, except `hook_deny` rows and OpenCode's `dispatch` and guarded child `stop` rows.
  `node scripts/opencode-child-evidence-proof.mjs` checks the child's `stop` rows before and after a resume.
  Codex has no Agent tool, and its stop and session payloads are not verified.
  The hooks let any payload they cannot read pass: a transcript with no Claude Code usage writes no `session` row,
  and a stop payload without `stop_hook_active` is never sent back.
  The Bash rules and the agent gates also run in Codex, so its blocks write `hook_deny` rows there too.
- **Drafts come from the Bash tool.** A draft opened another way, such as through an MCP tool, is not counted.
  A session that hands its pull request to a fresh session before any review round is counted as unreviewed: the round ran elsewhere.
- **Decisions on this machine.** The rows sit in this machine's log, so a decision another machine reviewed counts there,
  and a marker edited by hand counts nowhere. Confined project-run issue-session decisions are also absent, including
  decisions past a pause; the health report always discloses this exclusion. The sandbox grants no write to the log.
- **Only the plugin's own blocks.** A block by Claude Code's permissions, or by another plugin's or the project's hook, writes no row.
- **Costs are estimates** from list prices, read on the date each [price row](#model-prices) records, and priced
  [at report time](#prices-at-report-time). A model no table prices counts as zero.
- **A background dispatch** writes its `dispatch` row at launch, without time or tool counts.
  Further counts depend on the host supplying them in a `stop` row.
  The report counts `stop` rows with no `dispatch` row, so a host change that breaks the join is visible.
- **The delivery check reads the last message only, line by line.** It cannot know a path the dispatcher expected but
  the agent never named, and it reads a path mentioned on the same line as a delivery word as a claim.
  [hooks.md](hooks.md#delivery-check) has the rule.
- **`bytes` is the whole doc**, measured when the row is written, even when the agent read only part of it.
  It is the size of the copy the agent read, or of the project's copy once that one is gone, as with a removed worktree.
  Rows written before sizes were logged hold bare paths, of unknown size.
- **Doc reads come from transcripts.** The stop and session hooks take the paths from the agent's transcript when it ends;
  no hook runs on each Read. A doc an agent opens several times counts once for that agent.
- **No "read, not cited" count.** Agents follow a doc without naming it, and a handoff that lists `loaded_docs` names
  every doc it read, so whether the last message names a doc says nothing about whether the doc was used.
- **One lock, for rotation only.** Rows from concurrent processes never interleave, because each is one append.
  Only rotation renames the log, one process at a time, while it holds the log's lock, `dispatch-log.jsonl.lock.<n>`,
  the same lock as the [lesson inbox's](lessons.md); a process that finds it held appends without rotating, and never
  waits. Nothing rewrites a row. A reader takes no lock: it reads both parts again when the rotated one changed meanwhile,
  at most 3 times, and after that a report shows what it read, while [the residual floor](config.md#the-residual-floor) refuses.
- **A writer never waits on the log's path.** Every row is appended through one non-blocking open of the log
  (`lib/jsonl.mjs` `appendRowsAtOnce`), checked as a regular file on that same descriptor, which also reads the last
  byte to see whether the previous write was cut. A log the writer may write but not read is opened write-only, with
  the same checks, and appended without that probe. A named pipe, or any other entry that is no regular file, at the
  log's path makes the append throw at once, so the hook or command writing the row keeps its own error handling and
  never hangs, as the readers leave such a path at once.
