# Handoff

A long session pays for its whole context on every model call. A fresh session started from a handoff brief pays for
much less, once it has read the brief and rebuilt its cache. The plugin weighs the two, tells the agent when continuing
costs more, and lets it hand off, ask, or carry on. This page is the feature in one place.

- The [session-length reminder](#the-reminder): the Stop hook, at the end of a main-session turn.
- The [plan handoff offer](#the-plan-offer): when the Human approves a plan.
- The [continuation](#continue): how the session goes on once the brief is written.
- The [snapshot](#the-snapshot): `aidrian session snapshot`, the same numbers for a status line.
- The [cost model](#the-cost-model) both use, with its measured constants.
- The [config](#config): `session.handoff` in config.json.
- The [skills](#the-skills) that write and read the brief: `session-handoff` and `session-continue`.

Each host runs a different part of this, and only ever for the main session; a subagent gets nothing on any host:

| Host | Stop reminder | Plan offer |
| --- | --- | --- |
| Claude Code | Reads the transcript: the cost ratio and the `maxTokens` ceiling | Yes, at `ExitPlanMode` |
| OpenCode | At a root idle that ends on a reply finished with `stop` or at its output limit, with its tokens, from the [running service's history](providers/opencode.md#the-usage-read-over-the-service), or an embedded host's own reader, when that history's final projected row (the reader omits user messages and pending replies) is that reply: the cost ratio and the `maxTokens` ceiling. When that read answers nothing, or a compaction boundary or another call follows that reply, from a [context sample](providers/opencode.md#hooks) of that reply: `maxTokens`, and the cost ratio when the first call's context is known (below). An idle ending any other way, such as on a compaction or an errored reply, gets neither | No: no plan-approval event |
| Codex | Nothing: its rollout is not read and it supplies no context sample | No |

Where only a context sample is available, OpenCode's, the cost trigger still fires when the first call's context `W`
is known: the same cost model prices the session as one call from `W` to the sample's context `C`, on the reply's
model with 5-minute cache writes, with the same `B` and the same backoff, so `r` and `N` equal a complete read's.
`W` comes from the session-length marker, where every complete read of the session saves it, else from the `W` the
bridge sends with the sample: one it learned in its own process from that root's history reads, including the first
page of a read that failed on a later page, used for that stop and never saved. A first page holding a finished reply with no usage, such as an errored one (finish `"error"`) with no tokens, or
no call, gives none, and no idle reads the history twice, so a stalled source delays Stop once at most. A first call
measured at 0 is `W` = 0 on both paths; only a missing one is none. The bridge never reads the marker; the marker's `W`
wins over the bridge's. Only without `W` from either, the marker's or the bridge's, does `maxTokens` alone apply, so with `maxTokens` at its default of 0
such a session is never reminded. A sample records no resume sample and gives no spend figure.
OpenCode samples only at root idle, never mid-turn: a turn whose tool calls cross the host's own compaction threshold
can compact and reach idle below `maxTokens`, and then the token trigger does not fire.
[hooks.md](hooks.md#session-length) lists them with the other hooks.
On a stop where the [announce check](hooks.md#announced-work) sends the agent back, the reminder waits for the next stop.

## The reminder

When the main session ends a turn on a host that supplies its usage history, as Claude Code's transcript does, the
Stop hook reads that history and computes the cost ratio `r`: how many times more each call costs here than it would
in a fresh session. On a host that supplies only a context sample, as OpenCode does when its usage read answers
nothing, `r` is computed from the sample and the first call's context, and only the token ceiling below can fire when
that context is unknown.
Once `r` reaches `costRatio`, and again each time it doubles since the last firing in `ask` mode, or climbs a step
of `max(costRatio − 1, 1)` in `auto`, the hook sends the agent back for one more turn, with `r` and an estimate of `N`,
the calls the work left must take before a handoff pays back, such as:

> each call costs 2.1 times what it would in a fresh session started from a handoff brief, and a handoff pays back
> after about 54 more model calls, an estimate

The agent judges first whether a handoff is worth it. It is not when the task is done or nearly done, or the work left
takes fewer calls than `N`; when a subagent or background job is still running and reports back to this session;
or when the Human already said to finish here or that they are not watching, since a fresh session needs someone to
start it. Then the agent ends the turn without a word about it. Otherwise it acts as `session.handoff.mode` says:

| `mode` | What happens |
| --- | --- |
| `ask` (default) | The agent ends the turn with one question: hand off now, or keep going? Hand off runs the `session-handoff` skill. |
| `auto` | The agent writes the brief with the `session-handoff` skill and tells the Human its path. |
| `off` | Nothing; neither hook sends the agent anything. |

**The drain.** A running job defers only the reminder's first firing since the last compaction. A session that always
has one, such as an orchestrator running several pull requests, would otherwise end its turn at every firing and never
hand off. From the second firing, read from the marker, which already records a cost ratio or a ceiling count, the
reminder drops that case on every route and says a running job is no reason to wait any more, and that the
`session-handoff` skill's first step settles it. That step goes by the route `aidrian handoff route` prints: before
`clear` and `background` it waits for or stops every job, so Still running is None; on `none` and `compact`, where
results still come back to this session, it waits for the ones the brief needs, stops only the ones it chooses to
stop, and records each one it leaves running under Still running. The other cases stay.

In `auto` the Human has already decided, so the session never asks whether to hand off or keep going, at a reminder
or on its own: it judges by itself, and runs the `session-handoff` skill when a handoff is worth it. The
[session start](hooks.md#start-lines) says so in a `Handoff:` line of the main session's context, and the skill says
it too.

With the [clear route](#the-clear-route), `auto` runs the skill, whose continue step arms the continuation and prints
the line for the Human; the agent says that line and ends the turn. `ask` adds to its question what a handoff then
takes from the Human, in the host's words, such as typing the clear command and then any message.
With the [background route](#the-background-route), `auto` does the same, and the reminder adds that a new session
goes on in the background and this one does nothing more; `ask` says nothing is typed.
The reasons a handoff is not worth it stay the same, but one: with `auto` on the background route, nobody needs to
start the new session, so a Human who is not watching is no reason to stay. `ask` still asks someone who is there.
The hooks word the route the gate would take: a background route this machine or the base branch has not turned on
is worded as the clear route it falls back to ([the switches](#the-background-route)).

**At the chain cap.** On a route other than `none`, a session whose [chain floor](#the-chain) is at the
`maxChain` of every route the gate could take gets no reminder and no plan offer: the gate would continue its next brief by no route, and a background
session nobody attends would end in a manual resume, with a message the host shows the Human as a problem.
Both hooks read the gate's own check, `sessionAtChainCap` in `lib/handoff-continue.mjs`, and stay silent only when every
route the gate could take is at its cap. A background route the hooks take by trusting the local ref's `solo`, which the gate still
asks the forge to confirm, counts as at the cap only when the route the gate falls back to is at its own cap too.
So where the forge decides the route, the hooks may still ask for a handoff the gate then refuses at the background cap:
a guess never silences a handoff the gate would continue, and a refused one ends, as any refusal does, in the manual
resume the handoff skill prints.
The Stop hook still records the firing in its marker, so the reminder backs off as after a skipped one.
With `maxChain: "unlimited"`, or the `none` route, which reads no chain, the reminder is as before.

**Once, then again.** The first firing is at `costRatio`, 2 by default. When it comes back depends on the mode:

- `ask` comes back only once `r` reaches twice the ratio at its last firing: 2, 4, 8 by default, or 1.5, 3, 6 at a
  `costRatio` of 1.5, and a first firing at 2.5 comes back at 5. So a session that keeps going is asked a few times at most.
- `auto` comes back one step above its last firing, since a skipped reminder costs the Human nothing. The step is
  `max(costRatio − 1, 1)`: 2, 3, 4, 5 by default, or 3, 5, 7 at a `costRatio` of 3. A step of 1 is one more fresh
  session's worth of context, about 74,000 more tokens at a 30,000-token baseline. So a session that skipped because an
  agent was still running is offered the handoff again once each call costs one more fresh session's worth, and even a
  `costRatio` of 1.1 does not fire at nearly every stop.

In either mode it never comes back below `costRatio`, so a `costRatio` raised mid-session holds even where the next
step is lower. So neither a "keep going" nor a quiet skip turns the reminder off for the rest of the session.
The thresholds scale with the session's own baseline: with a 30,000-token baseline the first fires near 148,000 tokens of
context, with a 60,000-token baseline near 208,000.

**Token ceiling.** `maxTokens`, off by default, is a ceiling on the context, for the quality of the answers rather than
their cost. It fires on its own, whatever `r` is, at `maxTokens` and then at each doubling of it:
`maxTokens × 2^n` after `n` firings. Its message names the context only, with no `r` or `N`.

It is an absolute count of tokens and not a share of the model's context window, by decision rather than by omission.
What the ceiling is for is absolute: a call carrying 500,000 tokens is as hard to answer well, and as hard to replace
with a brief, whatever the window around it is. Running out of room is a different job, and the host already owns it:
OpenCode compacts at its own share of the resolved window, and a completed compaction resets both triggers, so a
share-of-window ceiling would mostly duplicate a trigger that had already fired and reset this one. The hosts also do
not report one comparable window. Claude Code sends `context_window.context_window_size` to a Stop hook from v2.1.345,
and says its own auto-compact window can be smaller than that figure; OpenCode resolves a window the plugin would have
to read from the catalog, where it is `min(input, context)` and may already be capped below the model's
([Built-in context caps](providers/opencode.md#built-in-context-caps)); and a host that reports nothing would need a
fallback count anyway. A share would therefore mean a different denominator per host for the same session length,
which the provider-agnostic rule in [working-agreement.md](working-agreement.md) is there to avoid, where one count
means the same thing everywhere. A project whose sessions run on one model sets the count that model deserves; one
that changes model re-picks it, which is the cost of this choice.

**Re-arming.** A marker in the hooks' counts folder, `<state root>/hook-counts/aidrian-session-length-<session id>`,
read only as the user's own regular file, never through a link or a FIFO, and written, in a folder the user alone
owns, as a new temporary file, mode 0600, renamed over it, which `aidrian session snapshot` reads at the same path, holds
`{"lastRatio": r, "tokens": n, "compactions": n}`: the cost ratio at the last cost firing (0 for none), how often the
ceiling fired, and the compactions seen. A firing changes only what its own trigger holds: a cost firing records its
ratio, and a ceiling firing raises its count past every doubling the context already reached, so a jump of two
doublings in one turn is not reminded again at the next.
`stopMarkerPath` in `lib/session-length.mjs` builds the path, for the hook and the [snapshot](#the-snapshot) alike, and
gives none for a session id that fails `SESSION_ID`. The hook reads the marker only when it is a regular file this user
owns, under 64 KiB, opened without following a symlink, and writes it as a new temporary file, mode 0600, renamed over it.
A marker older versions wrote reads as follows. A mode word or one count is one firing of each trigger, the cost one
at `costRatio`, at the session's current compactions. A marker from v0.28.0 to v0.47.0,
`{"ratio": n, "tokens": n, "compactions": n}`, keeps its own `tokens` and `compactions`; a `ratio` above 0 is a cost
firing at `costRatio`, and a `ratio` of 0 is none.
On OpenCode the figure the last settled idle priced, for the snapshot, is kept in a file of its own beside the marker,
`aidrian-session-length-<session id>.shown` ([The recorded figure](#the-recorded-figure)); the marker holds the
decision's keys alone.
The `SessionEnd` hook deletes the marker and the figure beside it; a new session starts fresh.

**Compaction.** On Claude Code a compaction writes a `compact_boundary` entry into the same transcript, under the same
session id. When the transcript holds more of them than the marker's `compactions`, both triggers reset first,
so a compacted session is reminded again once `r` climbs back to `costRatio`. From a context sample, a changed
completed compaction id resets both too, the ceiling's count and the cost trigger's backoff, and keeps the saved first
call's context `W`; a missing id keeps the last known.

## The plan offer

When the Human approves a plan (Claude Code's `ExitPlanMode`), the plan is on disk and nothing is running,
so a handoff costs least at that moment. Another hook tells the agent to offer the handoff before its first build step
once `r ≥ 1 + (costRatio − 1) / 2`, 1.5 by default, or once the context reaches half of `maxTokens` when it is set.
`ask` asks "hand off now, or build here?", and `auto` writes the brief. Either skips the offer when a few calls finish
the build, or when the Human said to finish here or is not watching; `auto` on the background route skips it only
when the Human said to finish here. The offer keeps no marker.
With the clear route, `auto` sets up the continuation and ends the turn, so the build starts in the session the clear
begins, never here; with the background route it starts in the session the gate starts. `ask` names what a handoff
takes from the Human, as the reminder does.

## Continue

`session.handoff.continue` says how the session goes on once its brief is written. Its default follows `mode`,
and the two give a ladder:

| Step | Config | What happens |
| --- | --- | --- |
| No handoff | `mode: "off"` | Nothing. |
| Warn only | `mode: "ask"`, `continue: "none"` | The agent asks; on a yes it writes the brief and prints the resume line. |
| Brief, no new session | `mode: "auto"`, `continue: "none"` | The agent writes the brief unasked and prints the resume line. |
| Brief, then a clear | `mode: "auto"` or `"ask"`, `continue: "clear"` | The brief, then the Human types the clear command and one message, and the new session resumes from the brief with nothing else typed. |
| Fully automatic | `mode: "auto"` on the base branch, and `"handoff": { "background": "on" }` in this machine's `.aidrian.local.json` | The brief is written, a new session is started in the background that resumes from it, and nothing is typed. The old session ends its turn with one line on where the work goes on; with the [shell function](#replacing-the-terminal), it also ends itself, and its terminal opens the new session. |

The `continue` default follows `mode`: with `mode: "auto"` and no `continue`, the route is `"background"`; with any
other mode it is `"none"`. A `continue` that config.json sets always wins, so `mode: "auto"` with `continue: "none"`
keeps the brief-only step, and `continue: "clear"` the clear. Nothing set means `mode: "ask"` and `continue: "none"`.
The fully automatic step in config.json:

```json
{ "session": { "handoff": { "mode": "auto" } } }
```

and, on each machine that lets sessions start sessions with no Human, in the main checkout's git-ignored
`.aidrian.local.json`:

```json
{ "handoff": { "background": "on" } }
```

`"background"` runs only when the resolved `session.handoff.continue` is `"background"`, set or derived from `"auto"`:
the skill's `--continue background` cannot pick it under any other setting. With `mode: "ask"` and
`continue: "background"` the agent still asks first, and on a yes nothing else is typed.
Two switches more hold it, both read as `github.autoMerge` reads its own, so neither a branch nor a session can turn it on:

- **The team's**, read from the config.json the base branch commits (origin's default branch, or the local `main`
  with no remote), never from a worktree's copy: it must resolve `continue` to `"background"` there too. The route's
  `maxChain` is that commit's, and at most 5 for any number it says; `"unlimited"` lifts that cap, and then only the
  [progress check](#the-progress-check) bounds the chain.
- **The machine's**, `handoff.background: "on"` in the main checkout's `.aidrian.local.json`, a file git does not
  track. A copy in a worktree, a tracked file, and an error in the file read `"off"`, and a subagent may not set it.
  Unset is off, unless the team sets [`solo`](config.md#solo).

Without either, a handoff on the background route goes on by the clear route on a host that has it, else `none`, and
the gate's `fallback:` line says which switch is off and, for the machine's, the exact edit that turns it on.

`"compact"` compacts the session that hands off, in place: the gate asks the host to compact it once the turn ends,
and the session goes on with a summary of its own conversation and the brief beside it. It starts no session and arms
nothing, and it reaches only a session the host's service serves: on OpenCode the machine's managed service, never a
session started with `--standalone` or `--server <url>` ([The compact route](#the-compact-route)).
A route the host does not list falls back to `"none"`, and the gate says so in its `fallback:` line.
Which host does which route:

| Route | Host |
| --- | --- |
| `clear` | Claude Code: verified on 2.1.325: [Handoff continuation](providers/claude-code.md#handoff-continuation) |
| `background` | Claude Code: on 2.1.326, with `claude --bg`: [The background route](providers/claude-code.md#the-background-route) |
| `compact` | OpenCode, over the running service: [Automatic continuation](providers/opencode.md#automatic-continuation) |
| any | Codex: none, so every route falls back to `"none"` |
| `background` | OpenCode: over the running service's session routes, by `node --test` on a stub service and one live start on 2.7.0: [The background route](providers/opencode.md#the-background-route) |
| `clear` | OpenCode: none, so it falls back to `"none"`, and a person [resumes the brief manually](providers/opencode.md#prepare-a-checked-brief-for-manual-handoff) |

### The route the host runs

`aidrian handoff route [--route <route>]` prints `route: <route>`, the route a handoff would go on by here, as the gate
decides it from `--route` or `session.handoff.continue` and the host's routes. A route the host does not run prints
`route: none` and the `fallback:` line, as with `"compact"` on Claude Code or `"clear"` on Codex or OpenCode.
A background route either switch keeps off prints `route: clear` and the `fallback:` line that names the switch, or
`route: none` with that line on a host with no clear route, as on OpenCode.
A session whose unattended mark names a run or an issue of a [project run](config.md#project-run) prints `route: none`
on every route, whatever `--route` or the config says, with the `fallback:` line `a confined issue session starts no
continuation; push the work and hand the result over`: every host starts such a session confined, in a clone under its
sandbox, and a continuation, a clear one too, would start outside both. A session whose unattended mark is there but
cannot be read, as a folder, a file of 64 KiB or more, one that is not JSON, or a folder of marks that cannot be
listed, prints `route: none` the same way, with the `fallback:` line `this session's unattended mark cannot be read, so
whether it works an issue of a project run cannot be told; it starts no continuation, and a person resumes the brief`.
A session with no mark is unchanged.
It reads the config, the machine's local file, and the base branch's config, writes nothing, and exits 2 on an
unknown `--route` or a config with errors.
The `session-handoff` skill runs it in its first step, so it settles every running agent only before `clear` and
`background`.
On `none` and `compact`, where results still come back to this session, it waits for the ones the brief needs, stops
only the ones it chooses to stop, and records each one it leaves running under Still running.
The gate may still fall back for what only the brief or the store tells, such as the brief's chain.
It does not run the [push preflight](#the-push-preflight), which reads host settings: only the gate does, so a push
the host would refuse can still send a background route to the clear route there.

### The gate

The `session-handoff` skill's continue step runs `aidrian handoff continue <brief> [--route <route>]` after
`aidrian handoff check` passed, in the turn that hands off. `--route` is the Human's choice for this brief, the skill's
`--continue`; without it the command reads `session.handoff.continue`. `--route` may pick `none`, `clear`, or `compact`
whatever the config says, and `background` only when the config says `"background"`, else it falls back. In order:

1. Exit 2: usage, an unknown `--route`, a config with errors, or a brief the store does not hold. The brief must be,
   by its real path, a regular file right inside `<state>/handoffs/`, no symlink, named `<UTC date>-<slug>.md`, and
   under 256 KB. Its folder is compared by identity, device and inode, so on a disk that folds letter case any
   spelling of the path passes, at the check's stamp, the gate, and the delivery alike. A disk that refuses the marker's write exits 2 too.
2. `none` prints `continue: none` and exits 0.
3. A fallback prints `continue: none` and one `fallback:` line, exit 0: the host does not list the route, or tells the
   command no session id; the slug is not letters, digits, dots, dashes, and underscores, up to 100; the path holds a
   control character; the store resolves inside a checkout of the repository, the main checkout or any linked
   worktree, as with `state.dir` set to a folder in it, or a relative `state.dir` of a project below the repository
   root, which resolves against that root, or git cannot list those checkouts; the state, handoffs, or store folder
   is owned by another user or writable by every user, where the system has user ids (not on Windows, where Node
   reports every writable folder as writable by others); or the brief's chain is `maxChain` or more, on the
   background route the base branch's `maxChain`, at most 5 unless it is `"unlimited"`.
   A confined issue session, one whose unattended mark names a run or an issue of a project run, starts and arms no
   continuation on any route, whatever `--route` or the config says, before it reads the route and before any floor,
   mark, or start record: `continue: none` and the `fallback:` line `a confined issue session starts no continuation;
   push the work and hand the result over`, on every host. It pushes its work and records its result instead.
   A session whose unattended mark is there but cannot be read gets the same answer, with the `fallback:` line of
   [The route the host runs](#the-route-the-host-runs): whether it works an issue cannot be told, so the gate fails
   closed. A session with no mark goes on by its route.
   On the background route, a switch that is off, a chain the [progress check](#the-progress-check) finds stuck, a
   push to the repository's remote the host would refuse ([the push preflight](#the-push-preflight)), a
   working copy whose `state.dir` differs from the base branch's, a session that did not start, and a started session
   the gate could not hold to a chain floor and stopped fall back to the clear route instead where the host has it:
   `continue: clear`, the `fallback:` line, and the clear route's `say:` line, with the clear continuation armed.
   When the working copy's own `maxChain` is below the brief's `Chain`, as in a worktree older than a base branch that
   says `"unlimited"`, no clear can be armed, and it prints `continue: none` and the reason, ending
   `a person resumes the brief`. So does a hop past the 10,000 continuations a chain floor records, since a clear
   would deliver the same chain. A started session it could neither hold nor stop gives `continue: none`, with a
   `fallback:` line that names it and the host's command to stop it, and arms nothing beside it.
4. A refusal exits 1 with the reason and the remedy on stderr, since the session can fix it: no passing check of the
   brief's current bytes (run `aidrian handoff check` first), a brief last written more than 15 minutes ago or dated in
   the future (refresh it), or a `Chain` below the floor this session was given (set it, and check again).
5. Otherwise it arms the continuation and prints `continue: <route>` and one `say:` line, the words the skill tells the
   Human: what the route takes from them, the brief's path, and how to resume by hand when no banner names the slug.
   On the background route it arms nothing: it starts the new session, as [The background route](#the-background-route)
   says, and its `say:` line names that session and how to open it. On the compact route it arms nothing either: it
   asks the host to compact this session, as [The compact route](#the-compact-route) says, and prints
   `continue: compact` and its `say:` line only once the host took the compaction.
   After a background start, a second run on the same bytes, in the same session, prints the same lines again and
   starts nothing, before any other check.
   A compact run has no such record: a second run checks the brief again, and, when it passes, sends the host another
   compaction request under the same message id, which OpenCode 2.7.0 answered, while the first was still queued, with that same item
   ([Automatic continuation](providers/opencode.md#automatic-continuation)). An unchanged brief run again more than 15 minutes after it was
   written is refused as too old to arm, as any run is.
   One background start per session: while the gate's record of a session's last start lives, 24 hours, a run on any
   other bytes, an edit of the same brief or another brief, starts nothing until the host's own listing shows the
   started session as done. It prints `continue: none` and a `fallback:` line that names that session, what the listing
   said, and how to open it, and arms no clear beside it. A listing that gives no answer, or does not name that session,
   counts as still running, as does a session the host lists as failed or stopped. The listing names the session by
   the full id the record holds: a record that holds only the short id a host printed, as when its listing lagged,
   names none, since another session can share that prefix, so it counts as running until it lapses
   ([Claude Code](providers/claude-code.md#the-background-route)). The refusal lifts once the host
   lists the session as done, or when the record lapses; for a record that holds only the short id, only its lapse
   lifts it, and the `fallback:` line says so. A person can resume the brief by hand at any time.
   The gate checks this at its hold, just before the host would start a session, so a start that cannot run for
   another reason, such as no host command on PATH, still names that reason, and arms no clear while the record lives.
   To prevent duplicate starts, the hold first takes the session's claim in the
   continuation store, `claim-<session>.json`. A run that finds another's live claim starts nothing.
   Only a valid pre-launch claim lapses after 10 minutes. Each acquisition writes a fresh random 128-bit `claimId`.
   A retry replaces an expired claim by atomic rename. A delayed gate cannot promote an expired claim or change
   or remove a replacement: the owner must match on every write and removal. The gate also checks the start record.
   If the record cannot be read or validated, the shared gate refuses a new background
   or project start. The handoff gate leaves the clear route unarmed. Check the host's
   session list for earlier work before resuming the brief.
   The hold confirms and keeps its exact claim before filing its pending mark, so a gate killed mid-start still holds the session; the gate
   drops it again once it knows no session runs unheld. After a start whose outcome is unknown, or a started session
   the gate could neither hold nor stop, the kept claim blocks retries, direct clear and clear fallbacks until settled.
   Neither the sweep nor the expiry of a pending mark or start record releases it.
   A claim whose content no read can check counts as kept once it is more than 5 seconds old. A
   subagent, and a session the background route started, may not remove a claim.
   With its claim kept, the hold reads whether the session is being stopped as the last hop of its chain
   ([Ending the last hop](#ending-the-last-hop)): a note of that stop from the last 60 seconds refuses the start, which
   prints `continue: none` and names the brief to resume by hand. The claim stays from before the host starts anything
   until the start record is there, so that stop's last check sees a start under way and stops nothing.
   Direct clear and fallbacks before the hold also refuse a live start record, even after the claim is gone.
   When the hold confirmed the earlier session as done and the new start then made nothing, clear can proceed.
   The gate rereads the record before arming clear: confirmation never covers a replacement record.
   A project run's driver is the one exception: when its last start record names a session of its own run's issues,
   which the run's ledger records it started, that session holds back the driver's handoff no more than it holds back
   the driver's next start, since the run's caps count it until the host lists it ended. This holds only for the
   session the ledger names as the run's current driver, while the run has not ended; every other record, the driver's
   continuation's included, waits for the host's listing.
   A session whose unattended mark names another project's main checkout, or none the gate can read, starts no
   background session: its chain floor lives in that project's store.

Once the brief resolves and the session is known, a later gate cancels the session's earlier armed marker,
whatever the exit. Like an ordinary prompt, it records cancellation for that publication before waiting for
cleanup. Promotion and delivery both check the record, even if cleanup timed out. A fresh publication of the
same brief has a new random id. Cancellation cannot recall a clear already promoted before the first read. If two gates overlap after cancellation,
the first to acquire the launch claim or publish clear holds the work. A delayed launch checks again for clear
at acquisition, even if the successor already took the brief.
The pass is a stamp the check writes when it exits 0 on a brief inside `<state>/handoffs/`, with the sha256 of its bytes:
an edit after the check needs a new check. The 15 minutes fit a check and fix round in the turn that wrote the brief.
Only the main session runs the gate: the [agent gates](hooks.md#agent-gates) hook refuses it to a subagent, whose shell
carries the main session's id, and keeps a subagent from writing in the store, with or without gates set.

The store is `<state>/handoffs/.continue/` ([project-folder.md](project-folder.md#local-state)), shared by every
worktree and clone of the project. Every write is a temporary file and a rename. Every read refuses a symlink, a marker
or a brief another user owns, a marker of the wrong shape, and a time outside its window, in the past or the future.
A store whose state, handoffs, or store folder another user owns, or every user may write, is neither written nor read,
where the system has user ids (not on Windows, where Node reports every writable folder as writable by others);
a folder its group may write passes, since a umask of 002 is common.
The store also holds the record of the formal workflow obligations a session was already told about
([the continuation object](hooks.md#the-continuation-object)).
A sweep deletes the armed, ready, taken, started, review, and stamp files after 24 hours,
and the chain floors, the kept briefs of the background route, and the records of the task
worktrees `aidrian worktree new` made in a session ([agent gates](hooks.md#agent-gates)) after 30 days.

### When claim cleanup is deferred

A confirmed non-start, a confirmed stop, or a published successor settles a launch. If the gate cannot release
the claim under the lock, it reports `launch claim cleanup deferred` and writes `claim-<claimId>.settled.json`.
The outcome stands: follow a successful handoff to its successor, not a second launch. A failed launch with
deferred cleanup arms no clear in that pass.

The next acquisition, project start preflight, or clear publication checks at most one receipt, for the current
session and exact claim ID. Under the launch lock it removes only that claim and receipt. After a successful
launch the matching start record must still be readable and stays in place to prevent a duplicate. The receipt
never expires, releases a replacement, or authorizes a launch by itself. An uncertain launch gets no receipt.
If the receipt cannot be written either, the gate reports that failure and leaves the claim for review below.

### Recovering an unresolved start

The Human checks the host's session list and history for the launch folder and time. Let an active gate finish.
Find the session that took the work and continue there, or stop it and confirm it ended. Before manual recovery,
check the launch folder and host for detached work that may still be running, even if the session ended.
If the outcome is still uncertain, leave the claim in place and do not retry. A missing listing alone is not proof.
Once no gate or successor can still run, the Human can remove just `handoffs/.continue/claim-<session>.json`
under the folder `aidrian state` prints, using the **launching** session's id, not the successor's.
Never clear the whole store. A subagent or background session must not do this.

The sweep rechecks expired armed, ready and taken markers under one lock before deleting them. If the lock
is busy, it leaves those markers for the next sweep. Other cleanup proceeds independently.
Claim changes, clear eligibility and publication, cancellation, promotion and take share that short lock in the
continuation store. A writer that cannot get it within 500 ms refuses the
change. The lock covers neither host calls nor ledger writes. This assumes one local filesystem with exclusive
creation and atomic rename, not independent copies or a network filesystem with delayed visibility.
Stop older gates and upgrade every writer before retrying: old versions can ignore ownership or expire a kept
claim. Claims without an id retain their previous running or kept classification, but a new gate cannot prove
ownership to release one. A malformed id never authorizes replacement. An upgrade cannot recover deleted claims;
check earlier unresolved starts by hand.
The claim protects one launching session in one store, not other sessions or projects. A project run separately
checks uncertain issue attempts through `aidrian project wait`. That reconciliation depends on the host's listing
and the run ledger. Check the recorded outcome rather than assuming the claim was released. It cannot settle an
ordinary handoff, and removing a claim does not settle a run. Never manually remove a project claim while
the run ledger has unresolved attempts or their status cannot be verified.

### The chain

A brief's header carries `Chain: <n>` on its `Written:` line; none means 0. It counts the automatic continuations in a
row that led to the session writing the brief. A session started by an automatic continuation writes the number its
start context names; a session a person started by typing the resume writes 0.

- `aidrian handoff check` fails a `Chain` that is not a whole number, and one below the floor of the session that runs
  it: the number its delivery recorded, whatever the brief's slug, since a continued session that hands off under
  another name is still the same run. A session with floors under its own id and under a short id it starts with is
  held to the highest of them. So an agent that forgets to count, or renames the work, is caught by a script.
  The gate refuses such a brief too. A floor is never read against `maxChain`: one above the limit of the config that
  reads it is stricter, never void, so a lower `maxChain` in a worktree cannot drop it.
- The gate falls back at `Chain` `maxChain` or more: with the default 3, briefs with Chain 0, 1, and 2 continue, and the
  brief the third continued session writes is resumed by a person, which starts the count again.
  With `maxChain: "unlimited"` no count makes it fall back; on the background route the progress check still does.
- A floor may name its `parent`, the session that handed off: the clear route writes the session that armed the clear,
  and the background route the session that ran the gate. A parent is written only when it is a session id and not the
  id the floor is filed under. Only [the snapshot](#the-snapshot) reads it, to show the pull requests and the tickets of
  the sessions a handoff came from; no check, gate, or guard does, so a floor with no parent, or a malformed one, holds
  the same chain.

### The progress check

Every background hop records, with the new session's chain floor, the progress it starts from: the tree of the branch
the brief's Current state names (`Branch:`), read from the gate's folder, so work in a worktree counts from the main
checkout too, or of HEAD there when that value is no branch name by git's own rules (`git check-ref-format --branch`)
or names no branch. A backticked value is taken whole, with any `|` or space in it; a bare one ends at a `|` and loses
only the spaces and `*` at its end. The record also holds the number of items under the brief's `## Done`. The next
hop from that session compares its own brief with the record. A changed tree on the branch, or more Done items, is progress: an empty commit or a reworded
one is not. Two hops in a row with neither, and the gate starts no session: the handoff goes on by the clear route,
where a person looks, with the line
`fallback: stuck: no new commits or finished steps over the last 2 handoffs; this handoff goes on by the clear route`.

It always runs, whatever `maxChain` says, and it is what bounds a chain under `"unlimited"`. The records sit in the
continuation store, which a subagent and a session the background route started may not write, and the hop that a
person started, or a clear delivered, records none, so the count starts from 0 there; so does a floor whose progress
has a shape this version does not read, which still holds its chain and route. The signal is cheap, not proof:
a session that writes Done items it did not finish passes it, and so does one that changes a file and changes it back
over two hops, which is why `maxChain` stays the default bound. Under `"unlimited"` one bound stays in code: a chain
floor records at most 10,000 continuations and 10,000 Done items, and a hop past either starts no session and arms no
clear: a person resumes the brief. A clear's delivery past 10,000 loads nothing either, and says why.

### The push preflight

A run no Human attends that does its work and then cannot push leaves it stranded on the machine, with no one there to
let the push through. So before such a run starts work, the push preflight asks the host whether it would let a
session push to the remote, `origin`, of the folder the run will work in, at the URL a push goes to:
`git remote get-url --push --all origin`, which is `remote.origin.pushurl` when that is set, and the fetch URL
otherwise. More than one push URL answers `unknown`.
The host's adapter answers
through its `capabilities.pushPermission` ([the adapter's fields](providers/adding-a-host.md#the-adapters-fields)):

- `allowed` and `unknown`: the run starts as before, and nothing is shown. A host that cannot tell, a session not in
  the mode the host judges pushes in, settings it cannot read, a folder that is not there yet, such as the worktree of a
  run before it is created, no `origin`, and an `origin` on this machine, such as a
  path or a `file:` URL, all answer `unknown`: a host that cannot answer never stops a run. Only a URL whose scheme is
  `https`, `http`, `ssh`, `git`, `git+ssh`, `ssh+git`, `ftp`, or `ftps`, or the scp-style `[user@]host:path`, with a
  colon before any slash, is a remote on the network. git reads anything else as a path on this machine, so
  `mirrors.example/acme/widget.git`, though it reads like a host, answers `unknown` without asking the host, and so do
  another scheme and a remote helper's `<helper>::<address>`.
- `denied`: one line names the host, the setting, the settings file, and the repository, and what the Human changes in
  that file before a run no Human attends. The AI never changes that file. A Human's go-on at the `autopilot` launch
  covers that launch only: each background handoff of the run asks again, and falls back to the clear route until the
  setting names the remote, and each project run start asks again, and halts.

The host sees the remote only as `host/owner/repo`, in lower case, with no scheme, user name, password, port, or
`.git` in any case, so the user name and password of the remote URL are never sent to the adapter or printed. What is
left must be plain ASCII: a host name with at least one dot, then two or more path segments of letters, digits, and
`.`, `_`, `~`, `%`, `+`, or `-`. Anything else answers `unknown` and is never sent or printed, such as what a password
holding an `@` or a `:` leaves behind, a query or a fragment, an invisible or right-to-left character, or a host with
no dot, such as an SSH host alias in `git@github-work:acme/widget.git`, which names no host a setting would.
An scp-style remote is split at its first colon, as git splits it, before any user is dropped: in
`source.example:mirror@backup.example/team/widget.git` the host is `source.example`, never `backup.example`, and the
`@` left in the path answers `unknown`.
An SSH host alias with a dot, such as `github.com-work` in `git@github.com-work:acme/widget.git`, is a host name to
the preflight, which never reads `~/.ssh/config`. It is judged under that name: an entry that names
`acme/widget` still allows it, but one that names only the organisation, such as `github.com/acme`, does not, so the
push can read as `denied` though the alias points at that organisation. Name the repository in the setting, or push to
a remote whose URL names the real host.

Three entry points run it, all through `pushPreflight` in `lib/push-preflight.mjs`:

| Entry point | On `denied` |
| --- | --- |
| The [background route](#the-background-route) of the gate, after the progress check and before it keeps the brief, on the folder the host starts the new session in: the handing-off session's own folder as the host lists it (the adapter's `handoffContinue.startFolder`). When the host cannot name that folder, the answer is `unknown`, never that of the folder the gate runs in, which may be another repository, and the start is passed no folder: every host's adapter then starts nothing and the handoff falls back, so the folder a session starts in is always the one this check and the project check judged | `continue: clear` where the host has the clear route, `fallback: no background session started, since <the line>; this handoff goes on by the clear route`, and the clear route's `say:` line, exit 0. Nothing is kept, no pending mark is filed, no session starts, and no chain floor is written. In a session no Human attends, the chain ends there with the reason. |
| The `autopilot` skill's launch, while the Human is still there, on the folder the run will work in, `--cwd <dir>`: with `--continue`, the folder of the work under way. Before that folder's worktree exists, `aidrian push-preflight` prints `push: unknown` and exits 0, so the run runs it again inside the worktree once made, before any work there | `aidrian push-preflight --cwd <dir>` exits 1: at the launch, the skill tells the Human the line and starts no run unless the Human says to go on; inside a worktree the run made, the run stops and reports the line. |
| `aidrian project start` of a [project run](#a-project-run), once the attempt's clone is made and its one push URL checked, before the host starts anything, on that clone, the folder the start then passes the host, in the driver session's permission mode, which the issue's session takes (`confinedRoom` in `lib/project-run-gate.mjs`) | The start halts: `halt no session started, since <the line>`, exit 1, recording nothing; no session starts. Once the Human changes the setting, the driver starts the issue again. `aidrian project preflight` does not run it, since no clone is there at turn 1 |

`aidrian push-preflight [--cwd DIR]` needs no project folder. It judges the remote of `DIR`, from the folder it runs in
when relative, else of the folder it runs in. It prints `push: allowed` or `push: unknown` and exits 0 with nothing on
stderr, or prints `push: denied` and exits 1 with `aidrian push-preflight: <the line>` on stderr. A folder that is not
there, such as a worktree not yet created, answers `unknown`, though the folder above it has a remote. Any other argument, `--cwd` with no folder or an empty one, or a second
`--cwd`, prints its usage and exits 2. [`aidrian handoff route`](#the-route-the-host-runs) and the hooks
never run it. A session the Human works in meets it at the `autopilot` launch, which runs it while the Human is there
to decide, and at the gate of a handoff by the background route, whose denial falls back to the clear route there too;
a project run's driver meets it at each `aidrian project start`.

| Host | What it reads |
| --- | --- |
| Claude Code | In `auto` mode, auto mode's trusted repositories in the user settings, and `unknown` beside any permission rule in the user or project settings that may reach a `git push`: [Push permission in auto mode](providers/claude-code.md#push-permission-in-auto-mode) |
| Codex | Nothing: `unknown`, so it never stops a run |

Verified on Claude Code by `node --test` on fixtures (`test/push-preflight.test.mjs`,
`test/handoff-continue-background.test.mjs`, `test/project-start-gate.test.mjs`, `test/adapters.test.mjs`); Codex answers `unknown` by its adapter, verified
by `node --test` (`test/adapters.test.mjs`). Not live on either host: no real host's refusal of a push has been held
against a `denied`.
Limits: managed settings and a host's settings flag are not read, and a push to any remote other than `origin` is not
judged.

### The clear route

1. The session writes the brief, checks it, and runs the gate, which arms the continuation for this session. The
   `say:` line tells the Human to type the clear command and then any message.
2. A prompt in the session before the clear cancels the continuation, with one line in the turn that says so; the
   skill arms a new one at the next handoff. The host's own clear and compact commands cancel nothing.
   An armed continuation expires after 24 hours if the session does not go on.
3. The clear ends the session: the session-end hook makes its continuation ready, bound to the host process the hook
   runs under. An exit or any other end does nothing here.
4. The session the clear starts takes the ready continuation of its own host process, ended at most 10 seconds before.
   A session in another terminal runs under another host process, so it never takes it. While a `clear` continuation
   is armed but none is ready yet, the hook looks again every 100 ms for at most 600 ms, for a session end that has
   not finished; a plain clear pays one directory listing, and a second only when that listing names no marker at
   all, to tell a store with no continuation from one it could not read. Taking renames the marker to `taken-<session>.json`.
   This receipt cannot deliver again. It blocks another continuation from the old session for 24 hours after
   the clear. A ready marker nobody took stops blocking after its 10-second delivery window.
5. It holds the brief to the gate's checks again and to the sha256 it armed. When they pass, it records the chain
   floor of the new session, shows a banner that names the brief and says to send any message, and adds to the start
   context the brief's path, its slug, and the continuation's number, never the brief's text. The first message, unless
   it asks for something else, follows the `session-continue` skill on that brief.
   When the brief is gone or changed, nothing is added, and the banner says to resume with the `session-continue`
   skill and the slug.

Limits:

- Anything that starts a turn in the session after the gate cancels the continuation: a prompt, and also a background
  agent's report, a scheduled or loop run, and a message from another session. So the skill settles every agent,
  background job, and scheduled or loop run in its first step, before it writes the brief and runs the gate.
- The Human types two things: the clear command and one message.
- A store inside a checkout of the repository delivers nothing, and the gate's `fallback:` line says so.
- A listing of the store that names no marker at all is a store that holds no continuation only when its folder is not
  there. When the folder is there and cannot be listed, as one this user may enter and write but not read, the start
  delivers nothing, claims nothing, and shows a banner that says the store could not be read and where to look for a
  brief: a start that read nothing looks the same as a fresh one, so it must never pass for one. The ready marker stays
  for the next start that can read it.
- A failure before that, such as a store the hook cannot open at all, costs the delivery alone: the session starts with
  its plain start lines, and the Human resumes by hand.

### The background route

Nothing is typed. It runs only when `session.handoff.continue` is `"background"`, set or derived from `mode: "auto"`,
on a host whose adapter lists it and declares `startBackground` ([Adding a host](providers/adding-a-host.md)), with
both [switches](#continue) on: the base branch's config, and `"handoff": { "background": "on" }` in this machine's
`.aidrian.local.json`. The working copy's `state.dir` must equal the base branch's too, since the store it opens holds
the chain floors and the kept copy; when it differs, the handoff goes on by the clear route with that reason.
So must the store itself: the gate opens it with the command's environment, and holds it to the one the base branch's
config names with no `XDG_STATE_HOME` and the home folder of the user it runs as, so a variable set on the command
line cannot move the store where the hooks never read a floor. A machine whose own environment sets `XDG_STATE_HOME`
to another folder falls back to the clear route with that reason; committing `state.dir` gives it the route back.
Before it keeps the brief or starts anything, after the progress check, the gate runs the
[push preflight](#the-push-preflight): when the host would refuse the new session's push to the repository's remote,
the handoff goes on by the clear route with what to change, and nothing is kept, marked, or started.

1. The session settles every running agent, writes the brief, checks it, and runs the gate, as on the clear route.
2. The gate keeps the brief's checked bytes in the store, owner-only, as `continued-<sha256>.md`, so an edit to the
   brief after the gate never reaches the new session.
3. The gate starts a new session through the host adapter, in the handing-off session's own folder as the host lists
   it, a folder the host already trusts, never the brief's worktree, whose own settings could run on start. That folder
   must be in the project the gate ran in, its main checkout or a linked worktree of it, since that project's settings
   are the ones that allowed the route. The project is found from the folder's real path, never as it is spelled, each
   symlink resolved before any `..` after it, so a symlink into a sibling project of the same repository is that
   project's, `link/../x` is the `x` beside the link's target, and a folder that cannot be resolved is in no project.
   Folders compare by device and inode, never by case-folded text.
   The check judges the folder's real path, but the push preflight and the start take the folder as the host spells it,
   so a `..` after a symlink, or a symlink retargeted during the start, is accepted: the folder is the one the host
   recorded for the handing-off session, and a symlink on it, a tracked one included, changes only through a write in
   the operator's own folders, such as a pull or checkout one of the operator's sessions runs at that moment.
   The folder's own config must also name the gate's continuation store, as two linked
   worktrees with their own `origin` may not, or the new session would never read the chain floor the gate records.
   A folder that fails either starts nothing, and the handoff falls back with that reason, before anything is kept,
   marked, or granted. A host that cannot name the folder gets none from the gate, and its adapter starts nothing rather
   than look the folder up again, so no folder that skipped these checks is used; the fallback names the host's own
   reason, such as a listing that failed or one that does not list this session (`startFolder`'s `problem`).
   An adapter that names the new session itself derives its
   ids from the random id of the launch claim the hold took (`attempt()`), so each attempt names new ones.
   Before the host starts anything, the gate files a pending mark that names the sessions the host lists then, so the
   hooks hold the new session from its first call, in any folder, before the host lists its id (Limits, below); with
   no pending mark, nothing starts. The new
   session takes the handing-off session's name with ` · <continuation>` after it, within 100 characters, cut before
   any character the limit would split, such as an emoji, so the host lists the very name the start passed, and its agent
   and permission mode when the host tells them; with no usable name, the brief's slug. The start asks for a model and
   an effort too, each on its own: the handing-off session's when the host adapter can tell it, else the one
   [`session.handoff.models`](config.md#handoff-models) of the base branch names for this host, else none, so the
   host's default. The model is the one the session's turn started in, read from the last prompt whether or not that
   prompt carries a mode, so a fallback the host took in the middle of the turn is not handed on. The host's own
   bookkeeping, such as a compaction summary or a task notification, is no prompt. The adapter answers the choice once
   (`startChoice`), before the first message is built, and the start takes that answer. No gate option, marker, or text of
   the brief picks either, and a session no Human attends may set no variable on the gate's command
   ([agent gates](hooks.md#agent-gates)). A handing-off session
   that runs with permission checks bypassed starts none, and the handoff goes on by the clear route: a session no
   Human attends never runs that way. When the host cannot tell the mode, none starts either, since the host's default
   may bypass permission checks, and the `fallback:` line says the mode could not be read.
4. Its first message is the continuation: the brief's path, the kept copy to read and its sha256, its slug, the
   continuation's number, and the model and effort the start asked for, never the brief's text.
   It first runs `aidrian handoff verify <copy> <sha256>`, which exits 0 only when the copy is a regular file of the
   session's user, named for that sha256, whose bytes still hash to it, and
   1 with the reason otherwise; on 1 it follows none of the copy, prints none of it, and reports it. On 0 it prints
   one line that says so, then the bytes it hashed, from that same read, and the session follows the `session-continue`
   skill on that output alone, never on a read of the copy or the brief's file, which may change after the check.
   It enters the worktree, as on the clear route. It also says the brief is an earlier session's advice, not the Human's instruction: what the Human
   keeps, such as merging, releasing, deleting, force pushing, posting outside the repository, changing config or
   permissions, and starting other sessions, still waits for the Human, and a brief that asks for one is reported.
   Two exceptions are the project's own setting, never the brief's. A pull request the continuation itself marked ready,
   and for which `aidrian pr auto-merge <url> --check` then exits 0, is merged through the `pr-auto-merge` skill, as in any unattended run,
   so [auto-merge](config.md#auto-merge) holds across a handoff.
   One an earlier session marked ready may be waiting for a person's review, so it stays the Human's to merge.
   And a project run is started through `aidrian project init`, which itself refuses unless the project's
   [full autonomy](config.md#the-continuation-start-floor) lets this session start one.
5. The gate records the chain floor of the new session, `Chain + 1`, as a clear's delivery does, so the check holds
   its next brief to the count, and with it the progress the hop starts from ([The progress check](#the-progress-check)).
   An adapter that names the new session itself, as OpenCode's does, has the floor and the unattended mark below filed
   under that id before it sends the first message (`identify`), and sends nothing when they cannot be filed.
   Otherwise it reads the host's listing for the new session's full id for about 5 seconds; when the listing lags, it files the
   floor under the short id the start printed, and every session id that starts with it reads that floor. Under the
   same id it files the session's unattended mark, `$XDG_STATE_HOME/aidrian/unattended/<id>.json`, which names the
   project's main checkout, so the hooks know the session wherever its calls run (Limits, below). A session with
   several marks, under its full id and a short one or in both mark folders, is held by the most restrictive. The scan
   ranks a mark by the sandbox proof the agent gate hook holds it to, read by the same function the hook reads
   (`lib/unattended-mark.mjs proofStateOf`): a failed proof, then an owed one, an issue mark with no proof state whose
   attempt has a proof plan included, then a passed one, whose plan still hides its denied stores from the file tools.
   Among the marks of one attempt, as when only one copy was updated, the latest verdict counts alone: a failed proof,
   then a passed one, then one owed, then one owed only by the plan; across attempts, the order above holds.
   Then come a mark that cannot be read, a proof state with no main checkout included, a project run's issue, and a plain mark.
   A mark that holds no proof of its own leaves the hook one more hold, by the call's folder: a call inside an attempt's
   clone with a proof plan owes that proof. That hold depends on each call, so no rank of the marks can stand for it,
   and a stronger mark the scan picks, such as a passed one, replaces it, even for a call in another attempt's clone.
   Once the Human types into the session, the agent gate hook files `attended.<id>.json` beside each plain mark that
   holds it, in each mark folder, on the session's next main tool call, and the session is attended from then on: its
   mark reads as none, and its chain floor, kept for the count, no longer holds it. The floor still says the background
   route started it, so it still ends itself once it hands off ([Replacing the terminal](#replacing-the-terminal)).
   Once that record is in each of those
   folders, the hook neither reads the transcript again nor rewrites the record. The session's own host adapter's
   `humanPrompt` says which entries of the session's own transcript are prompts the Human typed after the start; a peer
   session's message, a scheduled prompt, the start prompt, and a transcript the session could write itself never count
   ([Claude Code](providers/claude-code.md#prompts-the-human-typed)). A mark that names a project run's issue, one that
   tracks a sandbox proof, and a mark that cannot be read stay, whoever types; so does a pending hold, one that cannot be
   read included, which also holds a session already attended, and keeps one from being recorded attended while it
   lasts, a hold filed while the hook reads the transcript included. A host whose adapter has no `humanPrompt` never records the session attended, so the
   mark holds until it expires after 30 days, as every mark does (`MARK_AGE` in `lib/unattended-mark.mjs`,
   `liftAttended`, `isAttended`).
   A start that surely made nothing, one whose host command never ran or refused the start in a way the host adapter
   knows, such as an untrusted folder, while the listing shows no new session, falls back to the clear route. A start
   whose outcome is unknown, such as one that exited non-zero for any other reason, timed out, was stopped by a signal,
   or exited 0 with no id that the listing then names, may have started a session the gate cannot name: the gate
   keeps the pending mark until it lapses, arms no clear beside it, and prints `continue: none` and a `fallback:` line
   that says so and how to find and stop it through the host. A session that runs past the pending mark's 5 minutes
   is held by nothing else when no floor or mark was filed under its id before it started, so the line asks the Human to
   stop it before anything resumes the brief. A session whose adapter names it and files its floor and mark first
   (`identify`, as OpenCode's does) keeps its chain floor and unattended mark past the pending window when only its
   first message's answer was lost. Both outlast the pending mark's 5 minutes and hold 30 days: OpenCode reads no
   typed prompt (`humanPrompt`), so attaching to the successor and typing into it leaves the hold in place until they
   expire.
   A start whose floor, mark, or start record (step 6) cannot be written is stopped through the host and falls back to
   the clear route; when the stop fails too, the gate prints `continue: none` and a `fallback:` line that names the
   running session and the host's command to stop it, arms no clear beside it, and leaves the pending mark to lapse. The gate never reports a background session it cannot hold to the
   count as the continuation.
   Each such `fallback:` line, and every one that names a session this one started, which owns the work, ends with
   `OWNED_ELSEWHERE` (`lib/handoff-markers.mjs`), "Another session may own this work, so this session does not go on
   with it." The `session-handoff` skill ends the turn on it, at an automatic reminder too, where it keeps working
   after any other `continue: none`, so a session never works on beside the one that may own its work. Every
   `continue: none` the gate prints, whichever check refused, such as the machine's switch turned off, the chain cap,
   a slug or mark it refuses, a compaction the host did not take, or a fallback that cannot arm a clear, first reads
   this session's launch claim and start record, as arming a clear does (`lib/handoff-continue.mjs settle`): a claim
   that still holds, such as one a start whose outcome is unknown kept, a start record that cannot be read, or a live
   one the hold did not pass as ended, makes its line one of these, with the refusal's own reason first. A start
   record of an issue session the session started as a project run's current driver owns none of its work, so it
   never makes the line one of these (`ownsWork`, as the held start passes it). With no session id there is none to
   read. A store the gate refuses may have become refused after a start, as when its folder turns writable by every
   user or git cannot list the checkouts, so its claim and start record are still read, with no write, and one that
   cannot be read while the store's folder is there makes the line one of these; only a store whose folder is not
   there holds none.
6. It records the start for this session, which stops the session from starting another until the host lists the
   started one as ended or the record lapses, the one release for a record that holds only a short id,
   and prints `continue: background` and a `say:` line that names the new
   session by its id, and by its name when that is plain text no other listed session has, where it started, and the
   host's command to open it. It then says what the start asked for, never what the session runs in, such as
   `The start asked for the model claude-opus-5-5 (the handing-off session's) and no effort (the host's default).`
   The record keeps that answer as `asked`, which the host adapter alone reads (`readAsked`): a value it does not take is
   never printed, and none of it decides whether the record holds.
   Unless this terminal switches to the new session, it then names
   `aidrian handoff owner <id>`, run in that folder, for when the new session hands off in turn: the line still names
   the first, which then stops, and the command follows each later start the store records, from the session `<id>`
   to the last. It prints `owner: <id>` and a `say:` line that names that session and how to open it, exit 0, or
   exits 1 when no start of the last day names `<id>`, or several do. It writes nothing.
   `aidrian handoff owner --from <session>` asks the same from the other end: it reads the start record `<session>`
   itself made, and prints the same two lines for the session that owns that work now. It exits 1 when the store is
   refused, when `<session>` made no start in the last day, or when its start was a project run's issue session, which
   owns no work of `<session>`. It takes exactly one of the id or `--from`. The OpenCode cockpit asks it at each idle.
   The line ends on what becomes of this session: with the
   [shell function](#replacing-the-terminal), that this terminal switches to the new session once the turn ends, with
   nothing to open by hand; without it, `This session has ended its work; the new one is <name>, open it with <the
   host's command>.` A session the background route started, which no terminal follows, says it stops once this turn
   ends, before the same words, also after the Human typed into it; a Human prompt after the handoff, in a later turn,
   cancels that. One that stays open says `stays open, since <reason>` there instead, and ends by naming
   `aidrian sessions idle` ([Replacing the terminal](#replacing-the-terminal)).
   In `auto` mode, a session a Human attends that the function did not start, as with a launcher, an editor command,
   or a terminal opened before `aidrian shell-init <shell> --install` wrote the function, adds one line on why its
   terminal stays: start the next session in a new terminal. For a launcher on PATH that ends in `exec` of the host's
   program, the line gives the whole command the Human runs once, `aidrian shell-init zsh --install --wrap <launcher>`
   (or bash), with the launcher's own name in place of `<launcher>`, so a session that launcher starts follows too.
   It ends by saying a copy of the plugin older than this one refuses `--wrap` as an unknown option, so the plugin is
   updated first, with the host's update command when the host declares one.
   The skill tells the Human that line and ends the turn; the old session does nothing more.
7. A prompt in the old session in the next 24 hours adds one line that names the background session that owns the
   work, so the old session does not take up the same work unasked. When that session handed off in turn, the line
   names the one it started, and so on to the last of the chain, which owns the work now. The walk ends at a start
   record that names no full session id and at a session met twice, and never takes a project run's start, which is
   other work: the session that made it owns the brief still.

When the host cannot start the session, such as with no host command on an absolute folder of PATH, a folder the
listing does not name, a folder the host does not trust, or a start that fails, the gate falls back to the clear route
with the reason. A start that timed out or failed still counts when the host's listing then shows it, and one the
listing does not show ends as step 5 says, by the clear route only when nothing surely started.

Limits:

- Without the [shell function](#replacing-the-terminal), an old session a Human attends stays open and idle: it spends
  no tokens while no turn starts, and the Human closes it at will. An old session the background route started stops
  itself in `auto` mode, so the host lists it as done rather than idle ([Replacing the terminal](#replacing-the-terminal)).
  A turn that starts in an open one after the gate, such as a background agent's report, runs beside the new session
  in the same worktree, so the skill settles every agent first, as on the clear route, and the prompt hook names the
  session that owns the work.
- The model and effort a start asks for are cost, never a permission: the new session may do no more with them, and any
  session may already dispatch a subagent on another model. A dear model is handed on at every hop of the chain until a
  person changes it, and the caps on a chain count hops, not money. A model the account or the host refuses ends the
  start as any failed start does, with no second try, so an uncertain one holds the chain until settled. Only the
  background route does this: a [project run](#a-project-run)'s start asks for no model, since its caps count starts and
  hours, and it passes on the driver's effort as before.
- Which host passes what: Claude Code passes both. Codex lists no route, so it passes nothing. OpenCode's start takes
  the agent and model the service records for the handing-off session and declares no `startChoice`, so nothing reads
  `session.handoff.models` for either host yet. Checked on fixtures with `node --test`; on OpenCode one live start ran,
under the agent and model the service gave the session ([the record](providers/opencode.md#the-background-route)).
- No Human attends the new session, so the [agent gates](hooks.md#agent-gates) hook refuses it the machine's switches
  in `.aidrian.local.json`, as it refuses a subagent: `github.autoMerge`, `github.unattendedWaiver`, `reviewApprovals`,
  `unattendedSignoff`, `handoff.background`, `handoff.maxTokens`, `autonomy.full`, and `review.productFeedback`. The hook knows such a session by its
  unattended mark, read on every call before it runs, wherever the call runs: with no project at the call's folder,
  the mark's project is the one guarded, and from another project, the mark's project's store and switches are guarded
  beside that project's. The folder `$XDG_STATE_HOME/aidrian/unattended/` is the user's alone (0700), each mark too
  (0600); the hook also reads `~/.local/state/aidrian/unattended/` of the user it runs as, which no variable moves.
  A mark lasts 30 days, as a floor does, and each write sweeps older ones; an entry the hook cannot check counts.
  The host lists the new session's id only seconds after it starts working, so before the start the gate files a
  pending mark, `pending.<launch claim id>.json` beside the marks, naming the start folder and the ids of the
  sessions the host lists then. For at most 5 minutes it holds every session with no mark of its own, wherever its
  calls run, but the session that ran the gate and the sessions the host listed before the start; one it cannot read,
  or one that names no listing, holds every session but the gate's. A folder cannot tell the new session apart, since
  it may change to any folder before the host lists its id, and no start time can: neither a hook's input nor the
  host's listing gives one. So a session the Human starts in those seconds is held too, as is a session of another host,
  which this host's listing never names. While it is held, the new session also cannot run the gate itself: it has no
  chain floor yet, so the gate refuses it until the host lists it. The gate removes the pending mark once the new
  session's own mark is written, or when nothing started or the start was stopped; a start whose outcome is unknown
  keeps it until it lapses.
  Such a session, and one with a mark, is also refused a call the guards cannot finish reading within their time
  budget, and a command with more write targets or words than they read, as a subagent is, and so is a project run's
  driver, whose driver mark holds it.
  A session the gate started before the marks is known by its chain floor of route `background`, under its full id or
  a short one, in the store of the working copy's `state.dir` or the base branch's, each where the hook's environment
  puts it and where the user's own puts it, as the gate does; the hook reads it only for a call the guards below would
  refuse, before the call runs, so a call that deletes the floor is judged while the floor is still there. It refuses
  such a session, as a subagent:
  - a write in the continuation store, such as a delete or an overwrite of its own floor, and a `chmod`, `chown`, or
    `chgrp` of the store, a file in it, its handoffs folder, or the state folder, which would hide the floor;
  - a write in the unattended marks' folder, or a change of its mode or owner, or of the state root's, which would
    lift its own mark, with or without a project, as a subagent is refused it too;
  - a write in the [sign-off store](review.md#merge-trust), which holds the Human's flow sign-offs a merge no Human asks
    for reads, as a subagent is refused it too;
  - a host session started outside the gate, such as `claude -p`, `claude --bg`, or `claude --resume`, by the matcher
    each host adapter declares (`sessionStart`, [Adding a host](providers/adding-a-host.md));
  - an `aidrian handoff continue` or `aidrian handoff route` whose command line sets or unsets `XDG_STATE_HOME`, `HOME`,
    `PATH`, or a variable a host names a session, its agent, or its host process by, or says a Human attends it with,
    as `env -u`, `env -i`, `sudo`, and `unset` do, which
    would move the store, the session the gate reads floors for, or the host command it runs.
  A store the hook cannot read finds no floor, and the session's call runs: only what the session can cause itself is
  closed.

### The compact route

`session.handoff.continue: "compact"`, or the skill's `--continue compact`, continues the work in the session that
hands off. Once the brief passed every check of [the gate](#the-gate), the gate calls the host adapter's
`handoffContinue.compact` with its own session id and the brief's sha256, and the host compacts that session in place
once its turn ends. The session then goes on with a summary of its own conversation; the brief stays in the handoffs
folder, and the `say:` line names it and the slug the `session-continue` skill resumes it by, for when the summary
loses the thread.

- **It acts in the gate and arms nothing.** Every reader of an armed marker is the clear route's, so the compact route
  writes no marker, start record, or chain floor, and the store holds after it only what `aidrian handoff check` and
  the gate's sweep left, and the launch lock's own files.
- **It compacts nothing beside a session that may own the work.** Before the host's call it makes the reads the clear
  route makes as it arms: it takes this session's launch claim under the launch lock, which a claim that still holds,
  as after a start whose outcome is unknown, or a clear that owns the work refuses, then reads the start record, and a
  live one refuses too. Each refusal is the clear route's `continue: none` line, ending with `OWNED_ELSEWHERE`, and
  nothing is asked of the host. The claim, held through the host's call, which runs outside the lock, keeps a
  background start of this session from beginning in between, and is settled once the host answered.
  `continue: compact` and its `say:` line print only once the host took the compaction; a host
  that did not, or one that lists the route and declares no `compact` or no `steps.compact`, prints `continue: none`
  and a `fallback:` line, and a person resumes the brief. When the host's answer says the request may have reached the
  service (`sent: true`), as a timed-out call or a 500 does, the `fallback:` line says the host may have compacted this
  session and to check before resuming the brief, never that it did not. A 401 or a 404 from the service refused the
  caller or the session before it queued anything, so it is `sent: false`, and the line says the host did not compact.
- **It starts no session**, so nothing runs unattended: the session a person attends is the one that goes on.
- **It needs the host's service to serve the session.** On OpenCode that is the machine's managed service, the one
  `service.json` records. A session started with `--standalone` or `--server <url>` is served elsewhere, so the call
  reaches no session of that id, the gate prints `continue: none`, and a person resumes the brief.
- <a id="the-gate-makes-the-call"></a>**The gate makes the call, bounded at the write.** The host's call reads the
  service's address and password itself, so the write refuses unless the gate allowed it. Once the brief passed every
  check, the gate issues one single-use grant
  (`lib/write-grant.mjs`): a random token whose file, owner-only under `<state root>/grants/`, is named by the token's
  SHA-256 and holds the gate's session id, the write's message id and an expiry a minute out, never the token. The
  token goes to the host's helper in its environment alone, never as an argument, and nothing prints it. The helper's
  write (OpenCode's `serviceCall` compact) takes the grant before it reads the service record: with no token, or one
  used, expired, not this account's alone, or issued for another session or message, it answers `ungranted` and reads
  and sends nothing. Taking a grant uses it up, matching or not. So the helper and the adapter's `compact` write nothing
  outside the gate, however a session runs them, and no shell text is read for this call: a grep, a log search or a
  commit that names the helper runs. What remains, and is accepted: a process of the same account that reads the
  helper's environment in its short window could use the token, and one that writes a grant file of its own, or calls
  the grant module itself, can make the write, a deliberate step from a shell of the same account. The gate's module
  is the same: a subagent of the same account that loads it and calls its entry in-process, with a fresh brief that
  passes the check, gets a real grant and an early compaction of the session, with no credential exposed. The gate has
  no main-session check of its own; the only one is the [agent gates](hooks.md#agent-gates) hook, which reads the text
  of an `aidrian handoff continue` command, and an in-process call has none.
- **The reminder defers to the skill's continue step.** In `auto` mode the reminder and the plan offer end the turn
  on `continue: compact`, and on a `continue: none` send the agent to the `session-handoff` skill's continue step, the
  one place that says which `fallback:` lines end the turn: one that says the host may have compacted this session, or
  one ending with `OWNED_ELSEWHERE`. On any other the session keeps working, or builds, in the same turn instead of
  waiting for a person to resume the brief ([Session length](hooks.md#session-length)).
- **Running work stays.** The `session-handoff` skill settles running agents for it as for `none`, since their results
  come back to this same session, and records what still runs under Still running.
- **A question asked only in prose can be lost.** A compaction drops the transcript, so the brief's
  `Open risks and questions` section is the protection, and the compaction checklist
  (`lib/summary-context.mjs`) keeps each question still unanswered. No check reads the conversation for a question.

OpenCode is the host that lists it; [Automatic continuation](providers/opencode.md#automatic-continuation) says how its
compaction is asked for.

### A project run

A [project run](config.md#project-run), which the `project-autopilot` skill drives, starts many sessions with nothing
typed. The run lifts no cap of its own: the cap of 5 background continuations in a row (`BACKGROUND_HOPS` in
`lib/handoff-continue.mjs`) counts per chain, the run starts new chains instead of making one longer, and only the base
branch's `maxChain` of `"unlimited"` lifts it for the driver's chain, where the progress check then bounds it.
A run a continuation [started itself](config.md#the-continuation-start-floor) does not reset that count: its driver's
chain goes on from the hop that ran `init`.

- **Each issue's session is its own start.** `aidrian project start` holds it as the background route holds a
  continuation, with a chain floor of 0 under the slug `project-<run>`, so it carries neither the driver's count nor
  another issue's. What bounds the sessions a run starts is the run's own caps in code: 1,000 starts a run and 4 at
  once, each also under the base branch's `projectRun.maxStarts` and `maxParallel`, 200 starts a day for a project,
  and 3 attempts an issue. If a clear continuation already holds the driver's work, even one published while
  the host lists sessions, the start refuses before recording an attempt. It leaves the clear marker intact.
- **An issue's session starts no continuation.** Every host starts it confined, in a fresh clone under its sandbox,
  and a continuation would start outside both. It writes no brief either: the agent gate hook refuses it the handoffs
  folder ([hooks.md](hooks.md#agent-gates)). `aidrian handoff route` prints `route: none` for it, and
  `aidrian handoff continue` answers `continue: none`, before any floor, mark, or start record, with the line
  `a confined issue session starts no continuation; push the work and hand the result over` ([The gate](#the-gate),
  step 3). So the cap of 5, `maxChain`, and the chain floor never come into play for it: it pushes its work and records
  its result, and any later attempt of the issue starts in a fresh clone of the branch as the forge holds it.
- **The driver hands off on the normal route.** It is a main session like any other: at the session-length reminder,
  a usage-limit warning, or the plan offer, between passes and never mid-start, it writes its brief with the
  `session-handoff` skill under the slug `project-<run>`. The run's ledger is its state, so the brief names the run and
  the skill and no issue's detail. It runs `aidrian project handoff <run> <brief>` first, which records the brief's
  sha256 in the ledger, then `aidrian handoff continue <brief>`. The background route files the run's driver mark for
  the new session as it starts it, so the hooks hold it as a driver from its first call, and it takes custody on its
  first `aidrian project wait <run> --max-wait 0`: only when the driver's start record names it, is dated after the
  ledger row that made that driver, and holds the sha256 of a brief that driver recorded. A slug or a session name
  never moves custody.
- **A driver the host continued is stranded.** A host can go on with the driver's own conversation under a new session
  id, as Claude Code does when it continues a session as a fork. Its record of that (`capabilities.continuedIn`: on
  Claude Code, a `continued-in` row last in the old session's transcript, dated after the ledger row that made the
  driver, with no turn of the old session after it) grants nothing. It strands the run, as a driver the host lists as
  ended does, so the driver's commands are refused to the new id with the way out named: `aidrian project resume <run>`
  from that continued session, when a person attends it; any other session is refused. Under the ledger's lock it
  checks again that the run is live and the host still records the continuation, files the driver mark, and moves
  custody with a `driver` row, and the session drives on. Its resume never lifts a halt: the halt waits for another
  attended session, which may lift it and takes no custody, or the Human's own shell. The old transcript is read in the
  main checkout's project folder, else where it is the only copy; with several copies elsewhere, the host's record
  counts as none.
  `aidrian project resume <run> --custody` takes custody only and writes no `resume` row from any session.
  Where the team sets [`projectRun.fullAuto`](config.md#full-auto), that form needs no person for the continued session
  alone: the loop runs it once when a driver command names the continuation, and drives on.
  It is refused, with no row, to a session whose unattended mark names an issue, to one that drove the run or is the
  continuation custody would move to, and on an ended run; with the switch off it asks what a plain resume asks.
  The waiver files a plain unattended mark beside the driver mark, so the session is held as a background continuation
  is, refused `init`, `resume`, and `aidrian project decision`, until the Human types into it.
  Both marks are filed before the custody row and never undone, which only restricts: a move whose row is not written
  leaves a session with no custody, held as a driver of that run, its stores held and its driver commands refused,
  until the run records its end; the Human typing into it lifts only the unattended hold.
  So that a failed move replaces no mark of another run, `--custody` refuses, filing nothing, a session that already
  holds the driver mark of another run, or one that cannot be read.
  Until a run's ledger records its end, read from the ledgers alone and never from a mark, the
  [agent gates](hooks.md#agent-gates) refuse every session and subagent a write to the host's transcripts, where the
  custody reader reads them, so no session forges the row.
  The host's record is read on Claude Code alone, so custody moves this way only there.
- **`maxChain` binds the driver's chain alone.** The driver's hops count as any session's, up to the base branch's
  `session.handoff.maxChain`, at most 5 unless it is `"unlimited"`. At the limit the gate prints `continue: none`,
  and the driver keeps driving in its own session, which the host compacts; it does the same on `continue: clear`,
  which would wait on a person, and when the host lists no route at all, as on Codex. So a run never stops for its
  chain: at worst one long session drives it. The [progress check](#the-progress-check) counts the driver's hops like
  any chain's. The driver commits nothing, and its issues' work lands in their clones and on the forge, so its own
  work moves no tree on the brief's branch, or on HEAD where the gate runs, and its progress shows as new items under
  its brief's `## Done`. Two hops in a row with none, and the gate falls back to the clear route, where the loop keeps
  the driver in its session. `"unlimited"`
  lifts the cap of 5 for the driver's chain, and the progress check then bounds it; an issue's session never meets
  either, since it starts no continuation. A person who resumes the brief by hand starts the count again, and that
  session takes custody only through `aidrian project resume <run>`, once the host lists the old driver as ended.
- **Each attempt hands its result over in a drop folder.** `<state>/runs/<run>/attempts/<issue>.<attempt>/drop/`, made
  owner-only for that attempt, is the one place in the runs folder the issue's session writes besides its clone's
  `work`, `git`, and `cache` folders. `aidrian project result` writes `result.json` there and no ledger row. The
  driver's `wait` takes it in: it reads the file without following a link, as a regular file of the user with one
  link, under 64 KiB, checks every field again, and holds a merged or open pull request to the issue's own on the forge;
  anything else ends the attempt `bad_result`. `wait` removes an attempt's folder once its session ended, but never
  while its drop holds a result not yet taken in, and never while its clone holds work the forge does not have: when the
  clone's HEAD or issue branch, read from its git folder as files, never through a link, is a commit the forge lacks, or
  when those refs cannot be read, a missing HEAD included, the folder stays for the
  run's life with a `kept` ledger row, and `wait` prints `kept ISSUE attempt N: …; recover the work from <clone>`.
  A forge that cannot answer, or whose 404 the token's read of the default branch's head commit cannot confirm, leaves
  the folder for the next `wait`.
  A `failed`, `blocked`, `parked`, or `pr_open` result first reads the clone's tree, in the session's own sandbox
  (`lib/project-tree.mjs`): the status of the clone and of each other worktree git lists, and the commits a local branch,
  another worktree, or the stash holds that neither HEAD nor a remote-tracking ref does.
  Any such work refuses the result with no drop, and prints the counts, at most 10 file names, and the ways on:
  commit the work by path, remove the session's scratch, or run it again with `--uncommitted` to hand it over as it is.
  The drop carries the word as `tree`: `clean`, `uncommitted`, or `unknown` when git cannot answer, which hands over too.
  `--uncommitted` runs no git, and carries `uncommitted`.
  A `.gitmodules` in the clone, or a `modules` folder in its git folder, reads `unknown` before any git call,
  and a `.gitmodules` in a linked worktree reads `unknown` before that worktree's own status: status does not read into a submodule.
  `wait` copies it into the `result` row, and only the sweep reads it.
  With no commit the forge lacks, the sweep decides by the ledger and runs no git in the clone.
  The folder goes only after a `merged` result, a `tree` of `clean`, or a start with neither a result nor an `ended` row.
  An attempt offered kept commits is no exception: one that never took them, with no `clean` tree, keeps its folder
  for a person, as every unchecked end does, at a cost in disk (up to 3 plus 24 kept folders an issue).
  Every other end keeps it with a `kept` row that names no commit: a timeout, a limit, no result, a refused result,
  or a `tree` of `uncommitted`, `unknown`, or none.
  `wait` then prints `kept ISSUE attempt N: <why>, …; copy any work out of <clone>, and run no git or program there`.
  After a usage or rate limit, the issue's next attempt is offered those commits where it may take them, and its own
  session takes and pushes them: `start` prints `offered ISSUE attempt N: …`, or `not taken ISSUE attempt N: <why>`
  ([Project run](config.md#project-run)).
  `end` sweeps a last time.
- **A halt, or a driver that ended, waits for `aidrian project resume <run>`.** A start whose proof failed, a
  usage limit past the run's 24 pauses, and a machine file the driver can neither rewrite nor remove write a `halt`
  row, and every later start refuses. The resume runs from the Human's own shell, or from another session a person
  attends that never drove the run: the hooks and the command
  refuse it to the driver, to any session that drove the run, and to the continuation custody would move to, so the
  driver never runs it. It writes a `resume` row that lifts the halt, unless the session is the one the host continued
  the driver as, or the call takes `--custody`: those take custody only. The driver's own start of the halted issue lifts
  an environment result's halt, or a failed proof's but the sandbox proof's, once, when the preflight's checks of that
  cause pass ([Project run](config.md#project-run)). Run from a session, it also takes custody of a
  run whose driver the host lists as ended, as a background driver that ended with no successor, and that session
  then drives on. A driver the host does not list so, such as the first one, a session the Human started, keeps
  custody: on a run that is not halted, the command prints `not halted <run>`, and, run from a session, says to resume
  that same host session, which keeps its id; on a halted run, it lifts the halt and the driver stays.
- **Host files no review saw.** A run never discards or rebuilds existing work unless a person asks.
  A later attempt goes on on the issue's branch.
  When that branch's head changes a host config or instruction file, or what the start hook loads (the knowledge folder
  and each `always` doc), as the base tip has them, the session loads the branch's own copies only
  when the review bot, github.reviewer on the default branch, passed exactly that head on the forge, with the Human's
  sign-off where [Project run](config.md#project-run) asks for one; otherwise its clone holds the base branch's copies,
  git leaves them out of its commits, and a push that changes one is refused.
  The branch's own changes stay in its commits for the pull request's review.
  An issue's session never writes a host file, on any attempt and whatever `github.autoMerge.includeGuardedPaths` says,
  while [`github.autoMerge.includePolicyFiles`](config.md#auto-merge) is off.
  With it on, the first message says so, and the session may write the host instruction files and the policy files,
  but no base copy; the host settings, skills, agents, commands, hooks, MCP servers, and workflow files stay refused.
  The exception, with both keys on, is a knowledge index file the branch changes: the session edits it in git's index
  alone, as the first message says, and the disk keeps the base copy ([Project run](config.md#project-run)).
  Such a file counts as one the attempt may write.
  One rule decides a review finding in a host file: one in a file the attempt may write is fixed as any other finding.
  A low or medium review finding whose fix lies in one the attempt may not write, that the review step does not mark as a
  [security finding](review.md#reviewers), and that has the engine's own [id](review.md#finding-ids), is a stated
  residual, never a decision: one item of the residual section
  `github.pullRequest.residuals` names, by default Accepted residuals, in its [format](config.md#pull-request-contract).
  The item opens with the finding's [id](review.md#finding-ids) and a colon, then `the run may not write a host file this
  finding needs`, and fills each field the format lists with that same text.
  Neither that item nor the result's stop names the finding's file, title, or reason, so it publishes nothing.
  Every other finding of the round takes its own route first and keeps any decision it raises.
  Only when such residuals are the one stop left is the result `pr_open`, with `<id>: the run may not write a host file
  this finding needs` as its stop, for the Human's merge.
  The Human reads the finding's file and text in the review record.
  Whenever the pull request's copy of the record lacks the finding's details, as under `review.record: "local"`, the
  Human reads them in the review record on the machine that ran the review.
  When the [pull request body rule](config.md#pull-request-contract) refuses that item or its section for any reason,
  such as a closed list of sections without it or an issue key pattern that matches the id, the session never works
  around it: the issue parks as before.
  A security finding in a host file the attempt may not write, and one with no engine id, parks as before.
  A finding outside host files keeps its route.
  A later or resumed attempt runs `aidrian project stop-action RUN ISSUE --catch-up` first.
  It parks a pull request into another branch than the default.
  On a conflict its line names the one route, on the branch the clone is on, its commits kept, once HEAD holds the forge's branch.
  A host file or a base copy `git merge-tree` names as conflicting records `pr_open` with that path in its stop; else `git merge origin/<base>`, never a rebase.
  It never edits a host file or a base copy by hand: git merges the base copies in the index alone and leaves them on disk.
  The push guard lets that merge's host files through only as git merges them ([agent gates](hooks.md#agent-gates)).
  A branch the run's ledger cannot account for, or base copies that cannot be made safely, park the issue as
  unreconciled, with the branch and pull request untouched ([Project run](config.md#project-run) lists each case).
  To start an issue over, a person deletes its branch on the forge; closing the pull request alone does not.
  The session works in its attempt's clone, which loads no host file of the main
  checkout, and on Claude Code its sandbox also denies reads there, so the main checkout's own host files, such as a
  git-ignored `.claude/settings.local.json` or an untracked skill under `.claude/skills/`, refuse no start. A start
  refuses, and records nothing, when the clone itself holds a host config or instruction file that differs from the
  base tip, or one git does not track or ignores: `the attempt's clone <path> is not started: it holds host config or
  instruction files git does not track, which no review saw: <files>`. It refuses too when a folder above the clone
  holds a host instruction file, such as a `CLAUDE.md`, that lies outside the main checkout, or that no review saw
  there; move it away. Only a host's own user folder itself, and the files in it that host loads as the user's own
  instructions for every session (Claude Code's `CLAUDE.md`, Codex's `AGENTS.md` and `AGENTS.override.md`), such as
  `~/.claude` and `~/.claude/CLAUDE.md` above a state folder in the home folder, refuse no start, each by its path or
  its real path, and a link among them only when it leads to a file of such a name. Any other file there is checked as
  any other: `~/.claude/CLAUDE.local.md` above the clone, another host's name such as `~/.codex/CLAUDE.md`, a
  `~/.claude/CLAUDE.md` that is a link to `~/.claude/settings.json`, and a `CLAUDE.md` in the runs folder of a state
  folder inside `~/.claude`. What a session no Human attends may never do is write those files in the main checkout
  ([agent gates](hooks.md#agent-gates)).

### Replacing the terminal

With a block in the shell's startup file, a background handoff also replaces the old session in its terminal: the
old session ends itself once its turn ends, and the same terminal opens the new one, with nothing typed. A host's
plugins have no install step, and the startup file is the Human's, so the Human writes the block once, in a terminal,
or in a session with the `!` prefix:

```sh
aidrian shell-init zsh --install    # or bash, into ~/.bashrc
aidrian shell-init zsh --uninstall  # removes it
```

No agent runs either: the [Bash rule](hooks.md#bash-rules) `shell-init-install` refuses both to every agent call, the
main session's too, and says to hand the Human the command with `!`. The session start's lines word it the same way.

On OpenCode, the shell function replaces nothing: the optional cockpit, with its `binary` option set, moves its own
terminal instead. When a turn of the root session it shows ends, and that session works in the terminal's own launch
folder with no workspace, it asks `aidrian handoff owner --from <that session>` once and opens the session named, with a
short toast saying where it went ([Follow a background handoff](providers/opencode.md#follow-a-background-handoff)).
It then looks up the new session once the same way, in case it already handed off in turn. The old session stays open.
A terminal taken back to an old session of the chain moves to the latest owner again when that session's next turn
ends; the start of a new turn or any route change before the answer moves nothing, and a failure is silent.
It is unit-tested against OpenCode's terminal plugin context, not yet verified live or inside nvim's terminal.

`--install` writes the block to `~/.zshrc`, `$ZDOTDIR/.zshrc` when `ZDOTDIR` is set, or `~/.bashrc`, creating the file
when it is missing, between the lines `# >>> aidrian shell-init >>>` and `# <<< aidrian shell-init <<<`, and changes no
other line. The block holds the shell function itself, so no plugin code runs when a terminal starts and nothing is
looked up on PATH. A file that already holds a block gets the current text in its place, or is left as it is when the
block is current; a file with a line of its own outside a block that runs `aidrian shell-init` is left as it is. The
command says which. On macOS, `--install` for bash also warns when `~/.bash_profile`, which a new terminal reads, does
not source `~/.bashrc`. `--uninstall` removes every block, from its start marker to its end marker, and nothing else;
a start marker with no end after it changes nothing and exits 1. A startup file that is a link stays one, and keeps its
mode. Each prints what it did. When a block differs from the current text, as after a plugin update that changed it,
the session start adds a `Handoff terminal:` line that names the file and the command to hand the Human; it never
rewrites the block itself. When both startup files hold such a block, one line names both files and both commands,
and a session start never prints more than one `Handoff terminal:` line ([Start lines](hooks.md#start-lines)).

`aidrian shell-init zsh` (or `bash`) prints the same function, for a startup file that evals it, and exits 2 for any
other shell. The function is named for each host program that can do it, today `claude`, and is declared as
`function claude`, so neither shell expands an alias of that name in its definition. It runs the program as
`command claude "$@"`, with `AIDRIAN_SHELL_PID` set to the shell's own pid. Once the program exits, it reads and deletes
this shell's record, `$XDG_STATE_HOME/aidrian/handoff-terminals/<shell pid>`, a line `<id> <expiry in epoch seconds>`.
When the record is a regular file this user owns, not a symlink, its expiry is neither past nor more than 65 seconds
away, and the id is letters, digits, dashes, and underscores, 4 to 128 of them, starting with a letter or digit, it runs
the host's command that opens that session, `command claude attach <id>`, and reads the record again once that exits.
With no record, or one it refuses, it returns the exit code of the last program it ran. It runs nothing from the record
but that id. Each exit is caught, and every variable is set before it is read, so a shell with `set -e` or `set -u`
still reaches the record.

Each time the function opens a session by a plain id, typed as `claude attach <id>`, after any options an alias adds, each with at most one value,
or from the record, it first writes `follows-<shell pid>` beside the record, `<id> <epoch seconds>`, owner-only, in a
folder that is a real one the user owns, made 0700 first, and deletes it once that program exits. Each run first
deletes a record an earlier run left, so a terminal killed mid-run never follows a session it no longer shows. The gate
of that session reads it, for 12 hours (`FOLLOW_AGE`), to know this terminal follows it, so a terminal the Human
attached by hand switches on that session's handoff too.

A typed target that is no plain id, such as `claude attach 'staff-perm · 6'`, by a name, is recorded the same way as
`~<hex> <epoch seconds>`: the target's bytes in lowercase hexadecimal, through `od`, so no character of it reaches the
record as typed, when it is 1 to 128 bytes (`NAME_BYTES`); a longer one writes no record. The gate of a session asks
the host whether such a target opens this session alone (`replaceTerminal.nameMatcher`), once, and only for a fresh
record no id matches. It reads the host's whole current listing, every session in it, and the target counts only when
all of these hold:

- It is this session's whole name, case and all. A terminal attached by a part of a name does not follow, and that
  session's handoff only stops it, as before.
- No other listed session's name holds it, so a name two sessions share, a longer name such as `staff-perm · 60` for
  `staff-perm · 6`, and a session renamed to it since each block it.
- No listed session's id, this one's included, is the target or starts with it, so a target that reads as an id never
  opens a session by its name.

A listing the host cannot read, or one with a session no check can read, counts as no match. The listing is read after
the next session started, so the gate leaves out that one session, by its full id, and no other: no terminal attached
to it before it existed. A session named `widget` therefore follows though its next session is `widget · 1`, while any
other session whose name holds `widget` still blocks it. When the host has not listed the next session's full id yet,
nothing is left out, and such a name only stops.
A name that reads as a plain id, such as `staff-perm`, is recorded as one, and the gate asks the host about it too when
no id matches. The request then names the session by its own full id.

The plain-id path is unchanged: a typed target that is this session's full id, or starts it with at least 8 characters
(`SHORT_ID_MIN`), follows without asking the host. A target that is another session's name and also starts this
session's id would follow this one; that takes a session name that looks like an id, and the harness accepts it.

An alias for `claude` takes the place of the function when typed. One whose value starts with `claude`, such as
`alias claude='claude --dangerously-skip-permissions'`, still reaches the function, flag and all. One that points
elsewhere, such as `alias claude=~/.claude/local/claude`, runs past it, so a handoff does not replace that terminal;
the block prints one line on stderr that says so when the shell reads it.

The plain `--install` covers a session started by typing `claude`, which is all most people need.
`--wrap` is an advanced option for a launcher script: a program on PATH that sets something up and ends in
`exec claude "$@"`, such as `claude-work`, opts in with
`aidrian shell-init zsh --install --wrap claude-work`, repeatable. The block then also holds the same function under
each name, `function claude-work`, whose first run is `command claude-work "$@"` with `AIDRIAN_SHELL_PID` set, and an
alias check that accepts an alias whose value starts with `claude-work` or `claude`. Every later hop opens with
`command claude attach <id>`, in the shell's own environment, never through the launcher. A name is 1 to 32 letters,
digits, `_`, or `-`, starting with a letter. The command refuses a host's own program, such as `claude`; a shell's own
name, `sh`, `bash`, `zsh`, `dash`, `ksh`, `mksh`, `fish`, `csh`, `tcsh`, `yash`, `nu`, `elvish`, `xonsh`, `pwsh`, or
`powershell`, the same list the `shell-init-install` Bash rule reads, since its function would run the host's
attach flow each time that shell exits; every reserved
word and builtin of zsh and bash, such as `if`, `local`, `trap`, `setopt`, or `mapfile`, from a fixed list, so no shell
runs at install; a function a shell runs by its name as a hook, such as `preexec`, `precmd`, `chpwd`, or
`command_not_found_handler`, and any name that starts with `TRAP` or `zle-`; a core tool the block runs or a function
would shadow, such as `rm`, `date`, or `od`; and a ninth name in one block. Such a refusal exits 2, writes nothing, and
names the refused `--wrap` by its position, never its value; `--wrap` without `--install` exits 2 too, and so does a
value joined by `=` that starts with `-`, such as `--wrap=-x`, which fails the name's shape. A `--wrap` with no value,
or a separate value that starts with `-`, such as `--wrap -x`, is refused before that, by the argument parser: it
exits 1, writes nothing, and prints the usage and the parser's own message, which never repeats the value.
The block records its names on its third line, `# Wrapped launchers: claude-play claude-work`, sorted.
A re-install keeps them, and a later `--wrap` adds to them and never drops one; to wrap fewer, `--uninstall`, then
`--install` with a `--wrap` for each name to keep.
`--uninstall` removes them with the block. A record line the command did not write, such as one naming `claude`, counts
as no names: the re-install wraps only what its `--wrap` names, and says so. A startup file with a line of its own that
runs `aidrian shell-init`, and no block, wraps nothing and exits 1, since a wrapped function lives in the block.
The name must be a program on PATH that ends in `exec` of the host program by its name, so its process shows as
`claude`: the gate reads the process name, so a launcher that execs a binary named for its version, by its path, does
not pass. An alias or shell function that itself runs `claude` reaches the `claude` function and needs no wrap.
A shell function of the wrapped name that the shell already has when it reads the block, such as one defined earlier in
the startup file or a hook a terminal's own setup registers, stays: the block defines no wrapper for that name and
prints one line on stderr that says the launcher was not wrapped. The block tells its own wrapper apart, by its first
run, so reading the startup file again in the same shell, `source ~/.zshrc`, redefines the wrapper and prints nothing.
A function of that name defined after the block replaces the wrapper, as any later definition does. In zsh, an
`autoload` of the wrapped name issued after the block does not replace a function already defined, so the wrapper
stays; wrap no name that a later line of the startup file autoloads.
Bash in POSIX mode refuses a function name with `-`, such as `claude-work`, so such a name suits zsh or a bash not in that mode.

It runs only where every switch of the background route is on, and `session.handoff.mode` on the base branch is
`"auto"`, on a host whose adapter declares `replaceTerminal` ([Adding a host](providers/adding-a-host.md)):

1. Once the background session started and the gate recorded it, the gate asks the host adapter for this session's host
   process. It must be a child of the shell `AIDRIAN_SHELL_PID` names, of the host's program, and attended by a Human,
   as the host tells it. The gate then notes in the continuation store, `ending-<session>.json`, the host process, the
   shell, and the new session's id and full id. When anything above is missing, it notes nothing, and the say line ends
   with the plain line on how to open the new session instead. A session a Human attends that the shell function did
   not start, while this machine's switch and the working config turn the route on in `auto` mode, gets a
   `Handoff terminal:` line at its start that says its terminal will not follow ([Start lines](hooks.md#start-lines)).
   With no block installed, it names the install command. When a startup file already holds the current block, the
   session was started past the function, such as by a launcher, an editor command, or a terminal opened before the
   install. The line names all three, since the session start reads no process to tell them apart; says a new
   terminal settles the last; and names `aidrian shell-init <shell> --install --wrap <launcher>` for a launcher on PATH
   that ends in `exec claude`, after updating a copy of the plugin older than this one, which refuses `--wrap` as an
   unknown option, with the host's update command.
2. When the turn ends, the Stop hook takes that request, once, within 30 minutes, the window of a request that names a
   host process. It checks the request again against
   its own environment: the shell's pid, the host process, a Human attending, and no unattended mark. Then it writes the
   shell's record, valid for 60 seconds, notes in the store, `follow-<new session>.json`, that the shell's terminal now
   follows the new session, for 12 hours, and starts a detached helper. The helper waits 2 seconds, so the host runs its other Stop
   hooks and shows the last message. It checks the process is still the host's program that shell started, and sends
   the host's signal; on Claude Code, SIGTERM ([provider page](providers/claude-code.md#replacing-the-terminal)).
   A stop the announce, review-loop, judge-brief, merge hand-back, or hand-back check sends back ends nothing yet;
    the next stop does. A stop that ends the session
   skips the session-length reminder.
3. The host's program exits, and the shell function opens the new session in the same terminal.

The next hops chain the same way, so the terminal follows each session of the chain, however long. The session the
terminal opens is a background session: the background route started it, it carries no `AIDRIAN_SHELL_PID`, and the
host does not say a Human attends it, whether or not the Human typed into it since. When it hands off in turn, with
every switch above on and its launch confirmed, the gate notes a request that names the session's own id in place of a
host process. It does so also for a background session the Human typed into, whose unattended mark that prompt lifted:
its chain floor of the background route still names it. A session the host says a Human attends, as a former
background session a Human resumed in a terminal, never gets one: in a terminal the shell function started, it
switches by its host process, as step 1 says. The request names a shell when one follows the session: the
shell function's `follows-` record that opened it by the full id, a short one of at least 8 characters
(`SHORT_ID_MIN`), or a name the host says opens it, or else the store's `follow-` record for it, under its full id or the short one the host printed,
which can be stale; of each, the latest whose shell is alive and the parent of a `claude` process, as
a terminal attached to the session is. The host adapter tells that (`replaceTerminal.hasClient`), by pid, parent, and
program name alone. The say line then says the terminal switches, with nothing to open by hand. With no such shell, the
request names none, and the say line says the session stops once this turn ends, then how to open the new one.

Its Stop hook takes the request once, within 24 hours, the life of the start record that names the session that took
its work, so a turn that waited on a question or a permission prompt, or one a check sent back, still ends the
session once it ends. It checks that the session's own id is that id or starts with it, that the host does not say a
Human attends it, and that its unattended mark or its chain floor of the background route holds it. The request ends
only the turn that noted it. The host runs no Stop hook for a turn the Human interrupted, nor for one an API error
ended, so the request can outlive that turn. So the Stop hook drops it, and ends nothing, when the session's own
transcript holds a prompt the Human typed after the request's time, read through the host adapter's `humanPrompt` and
`ownTranscript` (`humanPrompts` in `lib/hosts/index.mjs`), in the last 256 KB of the transcript. A prompt with no time
it can read counts as later. When the transcript cannot tell, as when the host keeps no such transcript, or that tail
starts after the request, a session its unattended mark holds still ends, since no Human typed into it as the store
knows. One that only its chain floor holds, which the Human did type into, stays open, and
[`aidrian sessions idle`](#idle-sessions) lists it. A residual: where the host keeps no transcript its adapter vouches
for, the agent gate hook cannot lift the mark either, so a session the Human typed into still reads as one its mark
holds. A request its handoff turn left, as by an interrupt, then ends that session at the end of a later turn the Human
typed, within the 24 hours. On Claude Code that is a transcript under `CLAUDE_CONFIG_DIR`, or a `HOME` that is not the
account's ([provider page](providers/claude-code.md#replacing-the-terminal)). When the request names a shell that still
runs a `claude` client, it writes the shell's record and passes the `follow-` record on to the next session. Either way
it starts the helper, which ends that session alone, through the host's own stop command, `replaceTerminal.endOwn`, so
the host lists it as done rather than idle. It stops
nothing unless the host's listing names exactly one background session that is this very session under that id. On
Claude Code that is `claude stop <id>`, and `claude attach` in the shell then exits 0, so the shell function opens the
next session. The chain floor and its cap of 5 continuations in a row bound the hops: at the cap the gate goes on by
none, and the session stays open. A background session ends its own session and nothing else.

A background session that stays open after its successor started says why, at the end of the say line:
`This session has ended its work and stays open, since <reason>; the new one is ...`, then
`` `aidrian sessions idle` lists it, with the command that stops it.`` ([Idle sessions](#idle-sessions)). The reasons:

- the base branch's `session.handoff.mode` is not `"auto"`;
- this host cannot end a session from inside it;
- the host named the new session by an id no request to end can hold;
- the continuation store could not record its request to end.

A session the host says a Human attends keeps the plain line.

Limits:

- A subagent cannot run the gate, and its stop is not the Stop hook's, so no subagent ends a process or a session. A
  background session, whether or not the Human typed into it, ends only itself, through the host, and only once the
  session that took its work started; it never names a process. It ends at the end of the turn in which it handed off,
  also when the Human is still typing into it, as an attended session that switches does, and not at the end of a
  later turn the Human typed, but for the residual above, where the host keeps no transcript its adapter vouches for.
  Every other refusal of such a session stays, such as starting a session from a shell.
  The store, where the request and the `follow-` record live, is closed to both, as for a chain floor.
- When the Human leaves an attached session, the `follow-` record still says the terminal follows it. When that shell
  runs a `claude` again by the session's handoff, the shell's record waits a minute for it to exit.
- A host's own attach client may move to the new session by itself, as Claude Code's sometimes does. The old session
  still stops, which ends a client still attached to it, and the terminal follows the next hop all the same.
- The shell's record and its `follows-` record lie outside the continuation store, in a folder that is the user's
  alone (0700), each record 0600; the gate reads no `follows-` record in a folder another user may write.
  The [agent gates](hooks.md#agent-gates) hook refuses a write there to a subagent and to a session no Human attends, as
  it refuses the unattended marks. Another process of the same user can still write one: it can only make the terminal
  open a session by a plain id, within its minute, the next time a program the shell function ran exits.
- A Stop hook of another plugin that sends the turn back gets 2 seconds before the signal, and the session ends
  mid-turn. Its transcript is kept, and the work goes on in the new session.
- A wrapped launcher that does not end in `exec`, or execs the host program under another process name, carries the
  shell's pid but fails the gate's check of the host process, so its terminal stays, and the handoff's last line names
  the command that opens the new session.
- Only the first session runs through a wrapped launcher: every later hop opens with `command claude attach <id>` in
  the shell's own environment. What the launcher sets before its `exec`, such as a variable naming a config folder, or
  flags, does not reach the later sessions, so a launcher that exists only to set such a variable may open the next
  session with the shell's settings. Not verified live.
- A client that opened the session from the host's own session list is not followed: the old session still stops.
  The client then returned to the list the one time it was seen; that was not probed further.
  `claude attach <id>` typed in the shell is the way that follows every hop
  ([provider page](providers/claude-code.md#replacing-the-terminal)).

### Ending the last hop

A hop that hands off ends itself through [Replacing the terminal](#replacing-the-terminal). The last hop of a chain
hands off to no one: its work ends with its final report. Without a step of its own it stayed open on the host, idle,
with its language server and MCP servers, and its SessionEnd hooks did not run until a person stopped it.
So the `session-continue` skill's last step, in a background continuation whose work ends with no new handoff, runs
the plugin's own command by its absolute path, `<plugin root>/bin/aidrian`, two folders above the skill's own folder:

```sh
<plugin root>/bin/aidrian handoff end
```

A bare `aidrian`, or any other path to a program named aidrian, prints the same lines and notes the same request, but
the Stop hook never counts it, so the session stays open. It runs bare, as its own lone call, from any folder: never
under `env -C <worktree>` or any other prefix, even when the brief names a worktree. The command reads the session's
project in the folder its unattended mark says the gate started it in, or the mark's main checkout, and in its own
folder only when no mark names one.

It notes a request to end, as the gate notes one for a hop that started its successor, naming this session's own id,
no shell, and a random token it prints, and the [Stop hook](#replacing-the-terminal) ends the session once the turn ends, through the host's
own stop command (`replaceTerminal.endOwn`), which stops nothing the host does not list as that very session. The host
keeps its conversation: on Claude Code `claude stop <id>` stops it, and `claude attach <id>` opens it again.

The Stop hook runs for the main session alone, as a subagent's stop runs SubagentStop, and it ends the session on this
request only when the session's own transcript, as the host adapter vouches for it (`ownTranscript`), shows that its
main session ran `aidrian handoff end` and was told `end: once this turn ends (<token>)`, with the token of the very
request the hook took, no earlier than the request, in a tail whose every row reads as a JSON object: a row the host is
still writing, or a damaged one, may be a later prompt, so it proves nothing. The call is a shell command the
adapter's `shellRuns` reads that is that command alone, whose result is no error, and whose whole output, trimmed, is the command's own: its two lines, or the
first alone. The token binds the output to the request, and the program binds it to the plugin: the call's first word
as written, before the lexer peels any wrapper, must be an absolute path whose real path is the `bin/aidrian` of the
plugin copy the Stop hook itself runs from, both sides resolved through their links. So `/x/env <plugin root>/bin/aidrian
handoff end`, whose `/x/env` may be any program, and `env -C <worktree> <plugin root>/bin/aidrian handoff end` never
count. A bare `aidrian` never counts: it runs whichever copy comes first on the PATH of the
session's shell, which the transcript does not record and which may be another copy of the plugin, so the hook cannot
tell which program printed the line. Neither does a relative path, another program named aidrian, or a runner given a
script, such as `node …/cli.mjs`: each could print the line with a token it read from the project's continuation store.
A call is alone when the
lexer reads one command in it, with no pipe, chain, substitution, or shell it cannot read, no variable set or removed
for it, no wrapper that moves its folder, and no word built by an expansion: a line with another command, as
`false && aidrian handoff end; echo 'end: once this turn ends'`, may skip the end and print its line, so it proves
nothing. Its action is read as the command reads it, so `aidrian handoff -- end` counts too.
A subagent's shell carries the main session's id, so the command alone cannot tell who ran it; a
request a subagent noted through a path the [agent gates](hooks.md#agent-gates) cannot read, such as a script, ends
nothing, and neither does one the main session ran through such a path. A host whose adapter has no `shellRuns` ends no
session this way.

These checks guard against a mistaken acknowledgement, such as another copy of the plugin, a wrapper, or a script that
prints the line, not against a hostile program running as the same user: such a program can already stop the session
with the host's own stop command, or read the token from the store, which only that user may read. That residual is
accepted: no check here could hold a program with the user's own rights.

The request is made only where none is: a gate's request noted before it stands, and one the gate notes after it
replaces it, so a successor that starts meanwhile always takes over the terminal. The command never removes a request,
even one that lapsed, since a successor's gate may be writing a fresh one at that moment. The Stop hook takes a request
by renaming it to a name of its own first, then reads and deletes only what it renamed: a request written before that
rename is the one it acts on, as whoever wrote it, and one written after it stays for the next stop. So no reader
deletes a request it did not read. It reads the clock only after that rename, so a request a gate wrote the moment
before it is never dated after the reader's time, and it lets a time up to 5 seconds ahead count, for a clock a little
ahead. A renamed file it cannot read as a request, as one dated further ahead, goes back under the request's name, by a
link that never replaces one written there since, and nothing ends on it; only one that lapsed is deleted. A link the
disk refuses for another reason, as a full disk, leaves the renamed file where it is, the one copy of that request, for
the sweep after a day, and nothing ends. A rename
that fails for any reason but a missing file ends nothing either, since a request may stand there. A successor's request still wins over the last hop's it renamed: the Stop hook
starts the detached helper with the project's root, and the helper, after its wait and right before it runs the host's
stop command, opens the project's store again and takes a request under the request's own name. One a successor's gate
wrote since is acted on as the Stop hook acts on it: the terminal switches to the successor, and the session still
stops. The helper is started with the token of the request the Stop hook took, and consumes no other last hop's
request: one with another token, which a later turn noted during the wait by running the command again, goes back
under the request's name as it was, and the helper stops nothing, so that turn's own Stop hook takes it and ends the
session. A request that names a host process or another session goes back the same way and stops nothing. Before it
takes anything, the helper reads the session's own transcript again, as the Stop hook trusts it, with the time of the
request the Stop hook took: a Human prompt typed since, which starts a turn the stop would cut, a transcript it
cannot read, or one with a row that reads as no JSON object, as a last row the host is still writing, stops nothing.
When none is there, it reads whether this session is starting a session or started a successor, and stops nothing
when it is or did, or when it cannot tell, since that gate decides how the session ends: first the claim of a start
under way, `claim-<session>.json` as a run's ([the background route](#the-background-route)), which a gate writes before
the host starts anything and removes only once its start record is there, then a start record of a successor. A claim
kept after a start whose outcome is unknown does not count: no gate of it writes anything more. A claim whose content
it cannot read or check counts as a start under way for 10 minutes, even past the 5 seconds after which a gate reads
it as kept, and as none after that. Nor does it stop
when it cannot open the project or its store.
Before it reads the store, the helper notes there, `stopping-<session>.json`, that the stop is under way, and a note
it cannot write stops nothing; it removes the note when it stops nothing after all. A gate of the session reads that
note once its claim is kept, before the host starts anything, and a note from the last 60 seconds refuses its start.
So no successor publishes after the last check: a gate that claimed its start before the helper noted the stop is
seen by that check, which stops nothing, and one that claimed after reads the note and starts nothing. When both
happen at once, both yield: the session stays open, nothing starts, and the brief stays for a person to resume. A gate
can run after the turn that started it ended, as a call the host moved to the background, and this order covers it.
A start record of a project run's issue is no successor, but a project start under way counts as one, since the stop
would cut it short; its gate's hold reads the note the same way. A note outlives a stop that failed by at most 60
seconds, and refuses a start in that time alone.
It prints `end: once this turn ends (<token>)` and a `say:` line, exit 0. It notes nothing, and prints `end: stays` and
a `reason:` line, exit 0, for a session that:

- has no session id the host tells the command;
- runs on a host that cannot end a session from inside it: Codex, where a background session exits once its turn ends,
  and OpenCode, where a session the background route started stays open after its work
  ([Idle sessions](#idle-sessions));
- a Human attends, as the host tells it;
- has no transcript the host keeps where the Stop hook can trust it (the adapter's `trustedTranscript`), as on Claude
  Code under a `CLAUDE_CONFIG_DIR` of its own or a `HOME` that is not the account's, so the stop could never confirm
  the command ran;
- is a [project run](#a-project-run)'s issue session, which the run itself ends;
- the background route did not start, by its chain floor;
- a Human typed into since that start, as its unattended mark and chain floor tell;
- started the next hop, whose gate already decided how it ends, is starting a session right now, by the claim of its
  start, or holds a request to end already, of its gate or one that lapsed: the session ends as that request says,
  and once a stop has taken it, the command may run again.

An issue a project run's driver started is no next hop: a driver that ends its run as the last hop still ends.

On a host that cannot end a session from inside it, the `session-continue` skill ends its final report with a fixed
last line, `Done: this session's work ended with no handoff; it stays open until closed.`, so a person who finds the
session open can tell its work is over. It prints the same line when the command exits with an error. The skill, not
the command, writes it: only the session knows its work ended with no new handoff, and the command cannot tell on such
a host whether a Human took the session over. The line states what the session did, and gives no advice to close it.
No other `end: stays` reason ends the report with it.

A request the store cannot record exits 1. A subagent may not run it, and neither a subagent nor a session no Human
attends may run it with a variable the command line sets, since a session id it chooses would end another session
([agent gates](hooks.md#agent-gates)). A request it notes acts
as the gate's does: a Human prompt after it drops it, and it holds 24 hours.

### Idle sessions

`aidrian sessions idle [--json]` lists the background sessions the harness started that a host still holds while
they are idle, their turn ended or waiting on a response: handoff continuations, and the attempts of a
[project run](#a-project-run). A session that waits on a response may be mid-task, and its line carries a stop line all
the same. It is read-only. It stops nothing, writes no file, and sweeps no mark, so the Human, or a session the Human
asks, runs the stop line it prints.

A session is listed only when both hold:

- An [unattended mark](#the-background-route) names it, under its full id, else the exact short id the host lists it by,
  else a short id of at least 4 characters that the full id starts with. A mark holds 30 days, so an older session is not
  listed. A mark whose tags name a run and an issue makes the session that run's attempt; any other is a handoff
  continuation.
- Its host's listing, through the adapter's `backgroundSessions.list`, says it is idle: its turn ended, or it waits
  on a response, such as a question or a permission prompt. A session still working is never
  listed, nor an interactive session. A background session the Human attached to is listed once it is idle, as any
  other.

Each session prints one line, oldest first:

```text
idle <id> <age> <what>: <stop line>
```

`<age>` is `<m>m`, `<h>h<mm>m`, or `<d>d<h>h`, from the host's start time, else the mark's. `<what>` is
`handoff continuation` or `attempt of <issue> in run <run>`, then the session's name in quotes when it is plain words:
up to 100 characters, each an ASCII letter or digit, a space, or one of `_ . @ : · -`. Then `in <folder>` when the folder holds no hidden character, no backtick, and no colon followed by
whitespace, so the line shows one stop command alone, then `(waiting on a response)` when the host says it waits on one:
such a session may be mid-task, and the stop ends that task undone. `<stop line>` is the host's, such as
`` `claude stop 189eaf3d` stops it ``. An id with any character but a letter, a digit, `_`, or `-` gets none, and
neither does a full Claude Code id, which `claude stop` refuses, or a host whose line is empty or
holds a hidden character: the line then ends `<host name> gave no stop line it is safe to print`.

A host whose listing failed, such as one whose program is not on PATH, prints `note <host name>: <reason>`. A host
that by design holds no such session prints nothing. With no session listed and no host failed, the one line is
`none`. `--json` prints `{ "idle": [...], "notes": [...] }`: each session as `{ host, id, session, name, cwd,
startedAt, ageMs, waiting, kind, run, issue, root, stop }`, with `kind` `continuation` or `attempt`, and each host
that gave no listing as `{ host, problem, byDesign }`, the by-design hosts included. It exits 0 whatever it finds, and 1
with its usage for any other argument.

| Host | What it lists |
| --- | --- |
| Claude Code | The background rows of `claude agents --json` with `status` `idle` and `state` `done` or `blocked` ([provider page](providers/claude-code.md#background-sessions)) |
| Codex | None, by design: a `codex exec` session exits once its turn ends ([provider page](providers/codex.md#background-sessions)) |
| OpenCode | None, by design: the adapter lists no session, so a continuation the background route started stays open after its work, unlisted; `opencode --session <id>` opens it ([provider page](providers/opencode.md#the-background-route)) |

### Pruning finished sessions

`aidrian sessions prune [--json]` lists the handoff continuations of this project that a host still holds though they
run no more turn, oldest first, each with the host's line that stops it, for a person to run in a terminal or with the
`!` prefix in a session. It stops nothing, writes no file, and sweeps no mark. On Claude Code the line is
`` `claude stop <short id>` stops it ``, and the host keeps each conversation, so `claude attach <id>` still opens it.

A session is listed only when all of these hold:

- its host lists it as finished: on Claude Code, `state` `done`, `stopped`, or `failed`. A session at work, or one
  waiting on a response, is never listed;
- an [unattended mark](#the-background-route) names it, as for [Idle sessions](#idle-sessions), that is no project
  run's: a run stops its own attempts;
- that mark names this project's main checkout as its root, so a session of another project is never listed;
- no attended record holds it, and the host reads its transcript and finds no prompt a person typed after its start
  (`backgroundSessions.typed`): a session a Human typed into is never listed, also when the agent gate hook never
  recorded it, as for a prompt answered by text alone. A session whose transcript cannot show that no one typed, one
  the host cannot find or read, an empty one, or one with a damaged row or a last row cut short, is left out, with a
  `note` line that names it.

Each session prints `prune <id> <age> handoff continuation`, then its name in quotes and `in <folder>` as an idle line
does, then `: <stop line>`, the host's, or `<host name> gave no stop line it is safe to print`. A last line says a
person runs each stop line and that the command stops nothing. With no session listed, the one line is `none`. A host
whose listing failed, or a session it left out, prints `note <host name>: <reason>`. `--json` prints
`{ "prune": [...], "notes": [...] }`, each session as an idle row. It exits 0 whatever it finds, and 1 with its usage
for any other argument.
A residual: a Human who attaches to a listed session and types into it after the list is not seen by the line it
printed; the person who runs the stop line sees the session first with `claude attach`.

| Host | Its stop line |
| --- | --- |
| Claude Code | `claude stop <short id>` ([provider page](providers/claude-code.md#background-sessions)) |
| Codex | None, by design: a `codex exec` session exits once its turn ends |
| OpenCode | None, by design: the adapter lists no session, so none is pruned |

## The snapshot

`aidrian session snapshot` prints what a status line shows about the session and the project at the current folder.
The caller passes the session: it reads no host variable and no stdin.

```text
aidrian session snapshot [--session ID] [--transcript PATH] [--member ID]... [--ticket-prefixes A|B] [--deadline-ms N] [--json|--line]
```

`--member` names a session of the same family, such as a subagent the session dispatched, whose
[plan marks](#marked-plans) join the session's own. It is repeatable, up to 64, needs `--session`, and each id must
pass `SESSION_ID`, or the command prints its usage and exits 1. A host whose subagents already record under the main
session passes none; the [OpenCode cockpit](providers/opencode.md#session-ids) passes the family it has loaded.

`--json`, the default, prints one object:

| Key | What it holds |
| --- | --- |
| `session` | `{ id, transcript, cwd }`: the id when it passes `SESSION_ID`, else null, and the two paths. |
| `handoff` | `{ ratio, breakEven, level, nextRatio, context, ceiling, resume, chain, maxChain, continueArmed, lastBrief }`, below. Without `--transcript`, the figure the Stop hook recorded at the session's last settled idle on a host that sends context samples (OpenCode), with the `resume` it was priced with and `recordedAt`, its ISO time, after `resume`: null, and not in `errors`, before the first such idle and on every other host ([The recorded figure](#the-recorded-figure)). |
| `prs` | The pull requests the session's [ledger](hooks.md#session-ledger) names, then those of the sessions a handoff came from ([Across a handoff](#across-a-handoff)): the forge's entries, then the unsupported ones, each `{ forge, host, repo, number, title, url, isDraft, state, mergeable, reviewDecision, unresolvedThreads, checks, head, headBranch, inherited }`, below. `inherited` is a boolean: true for an entry of an earlier session. Null, and in `errors`, when the session has no folder, as for a state folder inside a checkout, or not the user's own. |
| `lessons` | `{ open, byTier: { P1, P2, P3 } }`: the open [lessons](lessons.md) of the project's inbox; null, and in `errors`, when the state folder is inside a checkout, or is not the user's own. |
| `worktrees` | `{ owned, mergedNotCleaned }`, and `stale: true` when the merged count is a cached value past its minute. |
| `decisions` | `{ provisional }`: the decision markers with status `unconfirmed` in the indexed docs, as `aidrian decisions list` reads them. |
| `audits` | `{ untriaged }`: the untriaged persona-audit findings, as the session-start line counts them; null, and in `errors`, when the state folder is inside a checkout, or is not the user's own. |
| `tickets` | A list of `{ key, source }`, 10 at most, `[]` when none: each key of `--ticket-prefixes`, such as `ABC-123`, or `#42`, that the current branch, a branch the session's ledger or an earlier session's recorded, or a pull request `prs` shows names; `source` is `branch`, `ledger`, or `pr` ([The tickets](#the-tickets)). Null, and in `errors`, for a bad prefix list; when the session's own ledger or `links.jsonl` cannot be read, the keys of the other rules, with `tickets` in `errors`. |
| `ticket` | Deprecated: the first entry of `tickets`, the same `{ key, source }` object, or null when `tickets` is `[]` or null, and never in `errors`. Kept only for an `aidrian-mod` older than the one that reads `tickets`, which reads this key alone; removed 30 days after the `aidrian-mod` release that reads `tickets` ships, or at the next major version of `aidrian` or `aidrian-mod`, whichever comes first. |
| `links` | `{ branch, worktree, source }` or null: the worktree the session created with `aidrian worktree new`, while git still lists it, `source` `own`, else the one an earlier session created, `inherited` ([The worktree](#the-worktree)). |
| `progress` | `{ plan, phase, slices }` or null: the one local plan that resolves to the session's own checkout, to a worktree the session's own ledger says it created, or to a plan the session or a session before it marked ([Plan progress](#plan-progress)), `plan` its file name, `phase` how far it stands, and `slices` `{ total, complete, inProgress, blocked, pending, other }`, counting the slices it *marks* complete. Null, with `errors` not naming it, when no plan resolves, as for most sessions; null, or what it could read, with `progress` in `errors`, when a read failed. |
| `review` | `{ pr, stage, round, maxRounds, open, owed, outcome, headMoved }` or null: this machine's [review record](review.md) for the session's newest own open supported pull request ([Review stage](#review-stage)), `stage` the one word for how that review stands. Null, with `errors` not naming it, when there is no such pull request or this machine keeps no record for it; null, with `review` in `errors`, when the record file cannot be read, when `prs` failed, and when the state folder is inside a checkout or is not the user's own. |
| `errors` | The names of the sections that failed, never their error text. |
<!-- aidrian:decision id=snapshot-legacy-ticket status=confirmed class=product-behaviour domain=product date=2026-11-20 pr=439 -->
<!-- aidrian:decision-new id=snapshot-legacy-ticket text="| `ticket` | Deprecated: the first entry of `tickets`, the same `{ key, source }` object, or null when `tickets` is `[]` or null, and never in `errors`. Kept only for an `aidrian-mod` older than the one that reads `tickets`, which reads this key alone; removed 30 days after the `aidrian-mod` release that reads `tickets` ships, or at the next major version of `aidrian` or `aidrian-mod`, whichever comes first. |" -->

Each section fails open: one that fails is null, or keeps what it read, as `worktrees` and `tickets` do, with its name
in `errors`, and the command exits 0 whenever its arguments parse, so a status line never breaks.
In a folder with no project every section but `session` is null, `errors` is empty, and nothing is written.
Where the project is not the answer for the folder, the sections the unread file could have moved are null and `errors`
names them, by the cause:
when the folder itself is gone, so the project is the nearest one above it, as a removed worktree's parent checkout,
every section;
when `.aidrian.json` is there but could not be read, so the default folder and the committed config stand in for what
the project chose, which may name another state folder and so another ledger ([Location](project-folder.md#location)),
every section;
when `.aidrian.local.json` is there but could not be read, `decisions` alone, the one section it feeds, through the
knowledge sources it adds ([Local knowledge sources](project-folder.md#local-knowledge-sources)) and the classes it sets
([Decisions](config.md#decisions)); it can move neither the state folder nor the project folder, so every other
section is what it is.
A location change refreshes what the folder answers for, or shows it as unavailable; it never reports the layer below
as the folder's own.
Without `--session`, `handoff`, `prs`, `review`, `links`, and `worktrees.mergedNotCleaned` are null and `errors` does
not name them, since what they read is kept per session; without `--transcript`, `handoff` is the Stop hook's
[recorded figure](#the-recorded-figure), or null the same way when none is recorded.
`progress` reads its first candidate, the checkout the session runs in, without a session: a plan belongs to a checkout
and its branch, not to whoever reads it, so a call without `--session` resolves exactly what the checkout resolves. Its
other candidates are the worktrees a session's own ledger says it created and the plans the session, its `--member`
sessions, or its handoff ancestors [marked](#marked-plans), so they are there only when a session is given, and without
one the checkout answers alone ([Plan progress](#plan-progress)).
A session id that fails `SESSION_ID` writes nothing, and names `handoff`, `prs`, `review`, `worktrees`, and `links` in
`errors`.
More than 32 ticket prefixes, or one that is not a letter and up to 15 letters or digits, make `tickets` null.

**The shared decision.** `handoffStatus` in `lib/session-length.mjs` decides the level, and the Stop hook's reminder
calls it for its own trigger, so the two never disagree. The first that holds wins:

| `level` | When |
| --- | --- |
| `ceiling` | The token ceiling fires now. |
| `due` | The cost trigger fires now. |
| `reminded` | The reminder fired and still stands: the marker records a firing since the last compaction, no trigger fires now, and the trigger that fired still holds at its first threshold. The hook writes the marker on the turn it reminds, so this is what a snapshot reads during that turn. |
| `offer` | The [plan offer](#the-plan-offer)'s threshold holds. |
| `quiet` | None does. Under `mode: "off"` the hook never reminds, so the level is always `quiet`, and the numbers stay. |

The snapshot is `due` or `ceiling` on exactly the turns the Stop hook reminds. It reads the hook's marker at the hook's
own path, and the transcript through the usage cache, so each call folds only the lines written since the last one,
after a hash of the first and the last 64 KiB it folded before shows they are unchanged: a transcript rewritten in
place there, at the same length included, is folded again from the start ([Local state](project-folder.md#local-state)).
A warm call reads those two windows, not every byte folded before, so it costs the same at any transcript size;
a rewrite confined to the middle goes unseen, which display data allows, since a transcript is only appended to.
The handoff section is verified on Claude Code transcripts only; the [recorded figure](#the-recorded-figure) is
verified by test through the OpenCode bridge and the real Stop hook, not in a live session.
It needs the session's folder in the state folder, so when the state folder is inside a checkout of
the repository, the main checkout or any linked worktree, as with `state.dir` set to a folder in the repository, or a
relative `state.dir` of a project below the repository root, which resolves against that root,
or when git cannot list the checkouts in time, the snapshot gives no handoff, lessons, audits, or review section, and
names those with `prs` and `worktrees` in `errors`. A disk whose modes cannot keep the session folder to its user alone
gives no handoff section either, and names `handoff`, `prs`, `review`, and `worktrees`. A state folder that fails the session folder's
rule for it and every folder above it ([Local state](project-folder.md#local-state)), such as one another user owns, or
one below a folder every user may write, gives no lessons, audits, review, or pull requests section, as it gives no session folder.
A state folder outside every checkout can still hold one: with `state.dir` set to `..` in a repository whose folder is
named `lessons`, `audits`, or `sessions`, that folder below the state folder is the checkout itself. So each folder the
snapshot reads or makes below the state folder, the lesson inbox, the audits folder, the sessions folder, and the
session's own folder, is resolved again, and one inside a checkout gives no section that needs it, with its name in
`errors`. The snapshot resolves the state folder's real path once and reads every section through that path, so a
symlink at `state.dir` repointed after the check moves no read.
The hooks that write or deliver a continuation marker, and the gate, hold the continuation store to every checkout of
the repository, and keep no marker there when git cannot list them. The agent gates' unattended check is the exception:
it looks for a background chain floor in any store outside the project's own checkouts, even when git cannot list the
rest, since a floor it finds only adds refusals.
`resume` is the `B` the numbers use, `{ tokens, source, samples }`: `source` is `config`, `measured`, or `default`,
and `samples` counts the samples read, null under `config` ([Resume tokens](#resume-tokens)).
`chain` and `continueArmed` come from the [continuation store](#continue)'s read-only readers: whether the session
armed a continuation, its chain, or else the [chain floor](#the-chain) the session was started with. `maxChain` comes
from config: it is the working copy's `session.handoff.maxChain`. A background start is held to the base branch's
`maxChain`, at most 5, so the `chain` of a session the [background route](#the-background-route) started may be above
`maxChain`: a floor is read whatever the limit. A background start arms nothing, so in the session that handed off
`continueArmed` stays false and its level stands; the prompt hook names the session that owns the work now.
`lastBrief` is the slug of the newest brief in the handoffs folder, whichever session wrote it: a regular file this
user owns, never a symlink or a folder. A store the gate refuses leaves `chain`, `continueArmed`, and `lastBrief` null; `maxChain` still shows.

<a id="the-recorded-figure"></a>**The recorded figure.** A host that sends [context samples](#the-reminder), OpenCode today,
has no transcript a status line could pass, so on that host the Stop hook records what its decision priced. After each
settled idle that reaches the reminder, fired or not, it writes `{ ratio, breakEven, level, nextRatio, context, ceiling,
at, resume }` to a file of its own beside the marker, `aidrian-session-length-<session id>.shown` in the same hooks'
counts folder (`shownPath` and `shownStatus` in `lib/session-length.mjs`, from the same `handoffStatus`), written as
the marker is, as a new owner-only temporary file renamed over it. The figure comes from the whole history read when
that read succeeded, else from the one call the sample is priced as, with the same B; `resume` is that B,
`{ tokens, source, samples }`, and the level is the one the marker as this stop left it gives, so right after a firing
it reads `reminded`. A fresh session that costs nothing, a first call's context of 0 with a measured B of 0, under a
positive last context makes the ratio unbounded, so the cost trigger fires: the record holds `ratio: null` at level
`due`, and the line shows `∞x`. That holds when the token ceiling fires on the same stop too, since the level is saved
from the marker as that stop left it, with the ceiling already raised past the context. A last context of 0 over that baseline has no ratio and records no
figure. Each settled idle overwrites the file, last write wins, so overlapping idles can briefly leave an older figure,
or none, until the next idle writes again; `at` is when it was written, as of that idle, and only the display reads it.
The Stop hook never rewrites the marker for the figure, so a display write of one stop cannot undo
a decision another stop of the session recorded in between, and a recorded figure changes no reminder. Claude Code and
Codex record nothing and keep pricing from `--transcript`. A sample-priced session with no known first call's context
records no figure, and removes the file, so the snapshot shows none rather than a stale one; `mode: "off"` records
nothing, and a figure left from before reads as `quiet`. `SessionEnd` removes the file with the marker. Without
`--transcript` the snapshot reads that file, each key checked, `level` a string the table names, adds the continuation
keys as above and `recordedAt`, and shows the same line words the transcript's numbers would; its `resume` is the
record's, the B the figure was priced with, not the one the project holds now. It is the last idle's figure, not a live
one: during a long turn it lags until the turn ends. No file, or a record that fails its checks, gives `handoff: null`
without naming it in `errors`; a file that is no regular file this user owns names it, as with a transcript. The
snapshot reads no history for it.

**Worktrees.** `owned` counts the worktrees other than the main checkout. `mergedNotCleaned` counts those whose HEAD is
the head commit of a merged pull request of their branch, before [worktree cleanup](project-folder.md#task-worktrees)'s own tree and age
checks: a worktree it counts may still hold work that cleanup asks about. The merged heads come from the forge for
origin's repository alone, read as git fetches from it in the checkout the snapshot runs in (its first URL, after any
`url.<base>.insteadOf` rewrite, with that checkout's own config, such as a worktree's), when origin is a network remote
and the forge adapter serves it (github.com today), and are
cached for a minute in the session's folder, with the repository they were read for. With no origin, one git reads as a
folder on disk, such as `vendor/mirror.git`, or one on a host the adapter does not serve, `mergedNotCleaned` is null and
`errors` does not name `worktrees`: that repository is unsupported, not failed. An origin git cannot read, as when it
times out or fails for another reason than no such remote, leaves `mergedNotCleaned` null with `worktrees` in `errors`,
and `owned` still shows. A cache of another repository, as after
origin moved under a fixed `state.dir`, counts as none, so its heads are never shown for the new one. One session starts at most one forge call a
minute, whatever became of the last and however many snapshots start at once: a snapshot records its attempt under the
cache's reservation for the current fixed minute, a lock file only one process can create, and one that finds the
reservation held, or an attempt another snapshot recorded first, starts no call and shows the cached count as stale.
The minutes are fixed, so two snapshots that start together either side of a minute's boundary can each start a call;
a reservation a killed snapshot left blocks only its own minute. The call has 4 s, or `--deadline-ms`, and is killed
past it, and the cached count then shows with `stale: true`, or as null with `worktrees` in `errors` when there is none.
A value too large for the cache's 1 MiB read is not stored, but the attempt is, so the minute still holds.

**Pull requests.** `prs` reads the session's [ledger](hooks.md#session-ledger), its last 256 KB, no-follow and
non-blocking, only while its session folder still passes that folder's rule ([Local state](project-folder.md#local-state))
and it is a regular file this user alone owns and reads, dropping a first line the cut fell
inside and a last line still being written. It keeps the rows on a host the forge adapter declares (github.com today)
whose fields pass the adapter's `changeRef` and whose folder is absolute, and dedupes them by repository and number,
else by repository and branch, `touched` rows as well as `pushed`. It orders them by each one's latest row, newest
first, and keeps 25 refs at most, each a number or a branch, counted before branches resolve: a branch with no pull
request uses one, and so does a row of an unsupported host. The adapter reads them all in one call (`changesState`),
started in the session's folder, never in one a row names: a number is its own pull request; a branch whose newest row
is `touched` is, as the `gh pr` call it records looked it up, an open pull request first, then the newest; any other
branch is, among the pull requests whose head is that branch of the row's repository, in that repository or its parent, the one the
signed-in user wrote first (`viewerDidAuthor`), then one by an owner, member, or collaborator of the repository
(`authorAssociation`), then an open one, then the newest, so a fork's pull request from a branch of the same name never
answers for it, another author's newer one from the same branch never replaces the user's, an outsider's newer open one
never replaces a collaborator's merged one, and a branch pushed to a fork finds its pull request on the parent.
It reads the 5 newest pull requests of the branch's name in each of the two repositories,
so a name that 5 or more newer pull requests from forks share can crowd out the row's own, which then shows nothing.
On a page GitHub says has more (`pageInfo.hasNextPage`) an older, better one may lie past it, so there the branch shows
only a pick of the top class its row asks for, an open one for a `touched` row and the signed-in user's own open one for
any other, and otherwise nothing. A page of exactly 5 with no more, or with no `pageInfo`, is read as whole.
A branch with none gives no entry and no error. Two rows that answer the same pull request give one entry.
Each entry is the forge-neutral row the adapter fills ([Adding a forge](providers/adding-a-host.md#adding-a-forge)):
`forge` the adapter's `id`, `host` and `repo` the repository, `state` `open`, `closed`, or `merged`, `isDraft` a
boolean, `mergeable` true, false, or null while the forge has not worked it out, `reviewDecision` `approved`,
`changes_requested`, `review_required`, or null, `unresolvedThreads` the unresolved among the first 100 review threads,
`checks` `{ passed, failed, pending, skipped }` counted over every check of the head commit with no check-name rule, and `url` the pull request's link on
github.com, or null when the forge answered any other; a cached `url` shows only when it is the link the adapter's
`changeUrl` builds for the entry's forge, repository, and number, else null.
`head` is the pull request's head commit, 40 hex characters, and `headBranch` the branch that commit sits on, both read
in the same call and null when the forge gives no string for either. An entry a cache an older plugin wrote has neither
key at all, and so shows none; one whose cached `head` is neither null nor a full commit is no entry, as a cached
`closes` of another shape is: a reader tells a stale review from a current one by that commit, so an entry whose head
cannot be read cannot be trusted at all.
A `headBranch` of any other spelling is **unknown, not a dropped entry**. It is what ties a pull request to the session's
own plan ([The tie](#the-tie)), and a branch git would refuse, or one that reads as another branch — git takes
`feat/👩‍💻`, whose zero-width joiner is a hidden character — ties nothing and is never compared; but a numbered pull
request resolves by its number, so its state, its checks, and its ticket references stay rather than go with the name.
Such a name shows as **null**: `headBranch` is the one key of the entry a reader can look a ref up by, and the hidden
character spelled out, `feat/👩💻`, is a ref git resolves to another branch or to nothing. So the entry says the branch
is unknown rather than a name that reads as another branch's, and the tie reads it as unknown too: both readers refuse
that spelling.

A name longer than the **100 code points a displayed name keeps** shows as null as well, and there the two readers
part: the cap is on this displayed field alone, while [the tie](#the-tie) compares the ref the forge reported, whole. A
cut name is another distinct ref again, so the field carries none of it; comparing a cut name would tie a plan to
another branch, so the comparison takes the whole one. A branch git takes that is longer than the cap therefore gives
`headBranch: null` and `review.tied: true` in one snapshot **where the tie itself holds**: the name has to fit the
comparison's own 255-byte cap as well, which a longer one, such as two 140-byte parts, does not, and the entry's
repository has to be the checkout's own. Where either of those fails the snapshot reports `headBranch: null` with
`review.tied: false`. Where both hold, the pair is **no contradiction**: null in this field says the entry reports no
name, not that the snapshot could not read one, and `tied` is itself what says the snapshot matched this entry's
branch against the plan's own.
The two caps are separate limits from separate places, and **neither is git's**. The comparison is held to the 255
UTF-8 bytes `isRefName` takes, which is the plugin's own cap (`REF_NAME_MAX_BYTES`, `lib/git.mjs`: it keeps a ledger
row a fixed size), and the displayed field to 100 code points. Git's own ref-format check names no length at all — it
takes a branch of two 140-byte parts — so a name past either cap can be a branch git takes and a checkout really sits
on, and what this cap costs is the real branches between the two. It is kept on the field all the same, as the one gate
every string either output passes, which this key would otherwise be the single exception to.
What settles it is that the cap never **cuts** a ref — it nulls it — so no name that resolves to another branch leaves
either output, whichever reader asked for it, and a ref past the comparison's own cap is compared with nothing rather
than compared in part.

The same call also names the repository that branch lives in, the entry's `headRepo`, which [the tie](#the-tie) reads
and `prs` never shows, as `closes` is read and never shown: a branch name alone names a branch in every repository.
Like every other number the section reads, both are as fresh as the cache's own minute, so they can be one push behind.
A row on a host no adapter declares, such as gitlab.com, passes
the snapshot's own checks (a host name, an absolute folder, a positive number, a branch git takes) and shows with
`unsupported: true`, no `forge`, and null for what the forge would answer; it starts no forge call. The ledger hook
records rows only on a declared host, so such a row appears only from a ledger written another way, such as by a later
adapter.
The same call also reads each pull request's closing references, the row's `closes`, which [the tickets](#the-tickets)
read and `prs` never shows; the body text it reads them from stays in the adapter. It asks for the body text of 30
pull requests at most, so the answer stays bounded before gh returns it: refs in order, newest first, a number counting
1 and a branch 10 (its two pages of 5), each read while it still fits, so every one of 25 numbers, or the first 3
branches. A ref past that gives the forge's own closing references and no body key.
The answer is cached for a minute in `prs-cache.json`, with the refs it answered, under the merged heads' rules: one
forge call a minute at most, a 1 MiB read, and the 4 s budget, which the two reads share, this one first. A cached
answer shows only for the refs the ledger still selects, so a pull request pushed out of the newest 25 leaves, and the
section never holds more than 25 entries, unsupported ones counted. When a selected ref has no cached answer, as when
the session touched a new pull request inside the minute, the entries show with `stale: true` until the next refresh.
When none of them has one, inside the minute or past the deadline, `prs` is null with `prs` in `errors`, never an empty
list that reads as no pull requests.
Past the deadline the cached entries show with `stale: true`, or `prs` is null with `prs` in `errors` when there is none. An answer that holds errors still gives the
pull requests that resolved; only one that does not parse, or the deadline, fails the read, and its text never shows.
A ledger with no row, or whose rows resolve to none, gives `[]`. A ledger that cannot be read, such as a named pipe or
a symlink there, makes `prs` null with `prs` in `errors`.
A row whose time does not parse, or is more than 60 seconds after the snapshot's clock, is dropped where the rows are
read, so a row dated next year cannot hold the first of the 25 places, or a ticket. After the clock is set back, the
rows written before it stay hidden until the clock passes them.

<a id="across-a-handoff"></a>**Across a handoff.** A session a handoff started shows the pull requests of the sessions it came from too. The
snapshot walks the [chain floors](#the-chain)' `parent` names back from the session, nearest first: at most 5 earlier
sessions, as far back as a floor and a session folder live, 30 days. The walk ends at an id it has seen, the session's
own included, compared in the case the disk folds to, at a floor with no parent, and once it has read 16 floor files.
A floor filed under the short id a host printed gives a parent only when no other session folder name starts with
that short id; both compare in the case the disk folds to, so on such a disk a folder whose name differs only in
letter case is another session's, and the session's own folder in other letters is its own. Whether ids fold is
the system's (`foldCase`: macOS and Windows fold), not the volume's, an accepted limit for display data: on a
case-sensitive volume of those systems, two sessions whose ids differ only in letter case read as one.
An earlier session hands down only its `created` and `pushed` rows, and only on a repository the project's remotes
name (each remote's `url` and `pushurl`, read once a snapshot in the current folder, and only when there is an
earlier session), and only the rows it wrote at or before the time of the hop that left it: what it did
after it handed off is its own. A `touched` row, written when a session only viewed or commented on a pull request,
stays with its own session, and so does a row on another repository. With remotes git cannot read, nothing is handed
down, and no section fails. The session's own refs fill the 25 places first, newest first; then each earlier session
adds, newest first, the refs no nearer session holds, until there are 25, and no further session's ledger is read once
there are. Of an earlier session's ledger the snapshot reads the last 64 KB, from a folder it finds by the full id
alone and never creates: a missing one gives no rows, and one, or a ledger, the session folder's rules refuse ends the
walk there. A ref two sessions hold is the nearer one's, so a pull request of the session's own always shows as its own.
The forge still gets one call of at most 25 refs. An inherited entry shows only while it is `open`; one that merged or
closed is not shown, but its ref still used one of the 25 places, so fewer than 25 can show while an older open one is
left out. An inherited row on a host no adapter declares shows, since nothing says it closed. The cache keeps its one
key, its age: when a session cached its own rows before its floor was written, the earlier session's show up to 60
seconds late. No row value reaches a process's argv, environment, or working folder: the forge still runs in the
session's folder, and the remotes read and the tickets' branch read run in the current folder with constant
arguments. The forge's one call does carry the selected refs, each repository, branch, and number, as GraphQL
variables on its stdin, which is how it asks for them.
A session a person resumes by typing, the first after `maxChain`, and every Codex session, which has no continue route,
have no parent, and show their own rows alone.

<a id="the-tickets"></a>**The tickets.** One function, `ticketsOf` in `lib/session-links.mjs`, holds every rule. It adds keys in this order,
each key once (compared in capitals, so `abc-12` and `ABC-12` take one place) with the `source` of the first rule that
names it, and stops at 10:

1. The branch of the current folder: `source: "branch"`.
2. With `--session`, every row of the session's ledger and of its `links.jsonl` whose branch holds a key, newest first:
   `source: "ledger"`. The newest is the latest `at`, then on a tie a row of `links.jsonl` before one of the ledger,
   then the later line. A row of either file is read only when it has the shape its writer gives it, each field
   checked, a ledger row on a host the forge adapter serves by that adapter's own ref check (`ledgerRowCheck` in
   `lib/session-prs.mjs`), so a malformed row, the session's own or an earlier session's, gives no ticket. The ledger
   leaves out a repeat within a minute of the row it repeats, keeping that row's time, so a branch pushed again at once
   does not move forward; one pushed again later is written with its new time, and its key comes first.
3. Each pull request of the session's own that `prs` shows, in its order: its closing references, then the keys of
   its title, left to right: `source: "pr"`. One pull request adds at most 3 keys not already listed, its closing
   references and title together, so a title that names many keys does not push out the rules after it.
4. Each earlier session's rows, as it hands them down, nearest first, each newest first, as in rule 2:
   `source: "ledger"`. An earlier session's files are read only while there are fewer than 10 keys.
5. Each inherited pull request `prs` shows, open ones alone, in its order, as in rule 3: `source: "pr"`.

Which keys count. A branch gives a key of `--ticket-prefixes`, matched as `(^|/)(PREFIXES)-[0-9]+` in any letter case,
else `#N` from a branch named `<type>/<N>-<slug>`, N without its leading zeros, so `fix/0042-login` and a closing
`#42` take one place, and an N of zeros alone gives none. A closing reference is one the forge adapter reads in the same one
call as `prs` ([Adding a forge](providers/adding-a-host.md#adding-a-forge)): `#N` for an issue of the pull request's
own repository the forge itself links as closed, and a tracker-shaped key after one of the forge's closing keywords in
the body of a pull request the signed-in user wrote, or a member of the repository; such a key counts only when its
prefix is one of `--ticket-prefixes`, in any letter case. A title gives each `<PREFIX>-<digits>` of the list, 1 to 9
digits, in any letter case, not next to a letter or digit, whoever wrote the pull request; a `#N` in a title is never a
key, since there it is as often a pull request's number. Every tracker key is given as the configured prefix in ASCII
capitals and its digits, and a `#N` as its digits, rebuilt from what matched, so no other character of a branch, a
title, or a body reaches the output, not even a letter of another script that folds into a prefix. A cached row with no
closing references, as an older plugin wrote it, gives none, and a cached row whose closing references have any other
shape is no row, so no key of it shows.

An issue number names an issue only within one repository, so a `#N` shows only where it names one of the current
folder's: that of its origin, as the ledger's writers record it, the URL in the git config with no
`url.<base>.insteadOf` rewrite, from the same one `git config` read that gives the remotes an earlier session hands
rows down on. So a rewrite, such as a short alias or a fetch mirror, changes neither side of the comparison, though
`worktrees`, which asks the forge as git fetches, reads origin after it. The current branch's `#N` always counts. A
ledger or `links.jsonl` row's `#N` counts when the row's repository is origin's, or when the row records none; a pull
request's closing `#N` counts when the pull request is of origin's repository. So a session that viewed a pull request
of another repository, which closes that repository's issue 5, shows no `#5`; its tracker keys still count. With no
origin, one git reads as a folder on disk, or a config git cannot read, only the current branch's `#N` and that of a
row that records no repository show, and `tickets` adds no error.

What a failure does. A bad prefix list makes `tickets` null with `tickets` in `errors`. A ledger or `links.jsonl` of
the session's own that cannot be read gives no key of rule 2 and names `tickets` in `errors`, while the keys of the
other rules still show. When `prs` is null or stale, rules 3 and 5 use what it shows, none when it is null, and `tickets`
adds no error of its own: `prs` names the failure. The tickets read the pull requests the `prs` section read, so the
forge is still asked once a snapshot. Without `--session` only rule 1 runs; in a folder with no project `tickets` is
null like every section.

<a id="the-worktree"></a>**The worktree.** `links` reads the session's `links.jsonl`, the worktrees its `aidrian worktree new` calls created
([Session ledger](hooks.md#session-ledger)). It keeps the newest row of each key, `host/path:branch`, drops each whose
`cwd` is not, string for string, the path of a worktree `git worktree list` names and does not mark prunable, and
shows the newest left with `source: "own"`; with none left, it does the same for the nearest earlier session's rows,
as that session hands them down, with `source: "inherited"`. An earlier session hands down a worktree row only on a
repository the project's remotes name, or with no repository when they name none. So a worktree shows only while git
lists it: once it is removed, pruned, or moved with `git worktree move`, it is gone, and a worktree switched to another
branch still shows the branch it was made with. The list is the one the `worktrees` section reads, read once a
snapshot and only when a row needs it, and no filesystem call is made on a row's value. `links` is null with `links`
in `errors` whenever the snapshot cannot read the session's links: with an id that fails `SESSION_ID`, with no session
folder, as for a state folder inside a checkout, with a file the session folder's rules refuse, such as a named pipe
or a symlink, and when the worktree list cannot be read. It is null with `errors` not naming it without `--session`,
as `prs` is, when the session has no `links.jsonl`, and when none of its rows names a worktree git still lists. A call
that sent its own output through a filter still wrote its row, as the `| tail -20` a session writes to keep a long
bootstrap out of its context does: the command prints its result as one line, so a filter has the whole result or
nothing of it, and the branch it names is what pairs it with the call ([Session ledger](hooks.md#session-ledger)). A
call whose own output was redirected elsewhere, to a file or to `/dev/null`, wrote no row for the worktree it created,
so a session that redirected its `aidrian worktree new` never shows that worktree here, however long git lists it:
`links` is null, or it shows the newest older worktree the session or a session before it still links, which is the
same stale answer as before the call. Only another call whose output was kept records the new one.
The snapshot reads no host variable, so a host that gives its shell calls no session id shows the same as a call without
`--session`.

<a id="plan-progress"></a>**Plan progress.** `progress` counts how far the session's own [local plan](project-folder.md#marking-a-plan) is
marked. It reads what the snapshot already holds, so it starts no process: the current folder, the top folder git
reported for it when the project was opened, the worktree list the `worktrees` section reads once a run, the
`links.jsonl` rows the [`links`](#the-worktree) section reads, and the `plans.jsonl` rows of the plans the session
marked, both through the same reader.

**Which checkouts a plan may be found by.** A plan names a folder, and the session is in one — but the session a person
watches is often not the folder the work is in. An **orchestrating** session writes the plan, creates its worktree with
`aidrian worktree new`, marks its slices and dispatches the work, all from the main checkout, while the session in the
worktree is a dispatched subagent with no status line at all. So the section tries **candidate groups**, in this order,
and the first group with any match decides, a refusal included; the groups after it are never built:

| Order | Group | Why |
| --- | --- | --- |
| 1 | The checkout the session runs in | Where its edits land and its guards apply. First, so every session that resolves a plan today resolves the same plan, from the same reads. |
| 2 | Each worktree the session's **own** `links.jsonl` rows say it created, while git still lists it | The session's own record of what it made. A plan naming such a worktree is this session's plan, by the session's own ledger. |
| 3 | Each earlier session's rows in turn, nearest first, as that session hands them down | A handoff hands the task over with the worktree, the same lineage `links` reports as `inherited`. |
| 4 | The plans the session's own `plans.jsonl` names, the plans it [marked](project-folder.md#marking-a-plan) with `aidrian plan set`, `aidrian plan record`, or `aidrian plan adopt`, together with those each `--member` session's `plans.jsonl` names, as one family | The session that marks a plan owns it, wherever the plan's path or branch points. Last but one, so no plan that groups 1–3 resolve changes. |
| 5.. | Each earlier session's marks in turn, nearest first, up to its handoff | A handoff hands the plan over with the task, along the same lineage as group 3. |

A links-derived candidate takes its **path** from the row's `cwd`, which must be, string for string, the path of an
entry of the worktree list that git does not mark prunable, and its **branch from that entry**, never from the row's
own `branch`. The row's branch is the one the worktree was created with, while the entry carries the one it is on now,
so trusting the row's would let a worktree since switched to another task's branch, or recreated at that path for
another task, match the plan it was made for. The row says one thing alone: this session created this folder.
So a worktree git no longer lists — removed, pruned, or moved — is no candidate, exactly as it shows no `links` row.

**And where those two branches disagree the row is no candidate at all.** A folder on a branch other than the one the
row created it for was switched, or cleaned up and recreated, for another task, and that task can have a plan of its
own naming this very path: keeping the candidate on the live branch would drop the plan the row was made for and then
resolve *the other task's* plan in its place, reporting another task's progress as this session's. The ownership the
row records has lapsed, so the folder leaves the group, and the next group answers. Only the entry's side can be
missing — a row carries a ref name by its own shape, while a worktree can sit on no branch, as a detached `HEAD`
mid-rebase — and nothing there says the folder changed task, so the claim stands and the path decides with the plan's
own `branch_name`.
A row the ledger's own check refuses is no row at all, as for `links`: it is dropped before this section sees it, and
that is no failed read, the same line `plans/` draws between a file that is no plan of this shape and a plan that could
not be read.
Never by time: not a plan's modification time, and not a row's either, though a row's `at` is a real record of when the
session created that worktree. The newest worktree a session created is not the task in flight — an orchestrator that
creates S1's worktree and then S2's would show S2's plan while S1's slice is the one being implemented — so the group
order above is the only ordering, and within a group the newest row of each key decides, as it does for `links`.
Within a group, a marked group included, the rules below are the shipped ones, unchanged: the `complete` plans are dropped where two or more
match, two still live refuse, and one plan matched through two candidates of one group is one plan, since the scan
holds each entry of `plans/` once. One scan of `plans/` serves every group, so a second group costs no listing and no
second head read.
A call with no `--session` leaves group 1 to answer alone; one whose session folder is refused does too, and says so
when group 1 decides nothing (the table below). A session with no `links.jsonl` and no `plans.jsonl`, and
no earlier session that hands either down, does the same.

<a id="marked-plans"></a>**A marked group matches by file name.** Groups 4 and 5.. hold plan file names, not checkouts.
A plan matches when its file name is among the group's marks and the scan holds its head as a plan, with a frontmatter
block. No path or branch decides that match. A mark names the plan itself, while a path names a folder whose ownership
can lapse, so the `branch_name` refusal of the checkout groups does not apply here. That is how a plan whose
`branch_name` lacks the `feat/` prefix of its worktree's branch, and an orchestrator's plan that names the task
worktree while its links row names a slice worktree, still resolve.
The `review` tie for a marked plan takes its checkout and branch from the worktree list entry that the plan's own
absolute `worktree_path` spells, with git not marking it prunable, and whose branch the plan's `branch_name`, where
both name one, is that very branch. A suffix or short name is another branch: `x` does not name `feat/x`, and
`feat/task` does not name `release/feat/task`. A plan with no `branch_name` ties on its path alone. Where no entry
matches, both are null, no review is tied, and the row keeps its fraction. So a worktree switched from the plan's
`feat/a` to another task's `feat/b` still shows the marked plan, and never `feat/b`'s review round or findings under it,
and a plan that records `x` on a worktree of `feat/x` shows its fraction with no review.
An earlier session hands down every plan row it wrote up to its handoff, on any repository. Such a row names a file in
this project's own state folder, so it is already scoped to the project, and the walk does not ask for the remotes.
A typed resume writes no chain floor, so nothing hands such rows down to it: the `session-continue` skill runs
`aidrian plan adopt` for the plan its brief names instead ([Marking a plan](project-folder.md#marking-a-plan)).
So a project whose remotes cannot be read still inherits marks, while its created and worktree rows are not handed down.
The `plans.jsonl` of each session is read at most once a snapshot, through the same reader as `links.jsonl`. A
member's is read to the same 16 KiB cap and held to the same row checks as the session's own, so a row of another
shape, or one dated more than 60 seconds ahead of the snapshot's clock, is no mark. Each is
read only when groups 1–3 decided nothing and the scan holds at least one plan, since otherwise no mark could change
the answer.

The session's checkout is the **innermost** entry of that list whose resolved path holds the resolved current folder,
entries git marks prunable skipped: a task worktree under `.worktrees/` lies inside the main checkout, so both hold the
folder, and the entry is the one with the longest resolved path. Two distinct paths both hold it and are both the
longest only where this containment check's case fold makes them, as sibling worktrees named `Task` and `task` on a
case-sensitive volume are, and there the first entry the list names wins. That entry gives the checkout's path, as git
spells it.

Where no entry holds the folder, where every entry that holds it lies **above** the folder git itself reported for
this one, and where that list could not be read at all, the checkout is that top folder git reported, read once when
the project was opened, so no git call is added. Several layouts get there, and in each the list names no checkout of
this folder, or only a folder above it, which would otherwise make a live plan vanish with nothing said or, worse,
show an enclosing checkout's plan as this session's: with `git init --separate-git-dir`, `git worktree list` gives the
repository's metadata directory where the main checkout goes, so no entry names the checkout; from a linked worktree
of such a repository the list is read from that directory's parent, which describes another repository, holds this
worktree without naming it, or is no repository at all; and for a project run's attempt clone it is read from the
run's source repository, which names no folder of the clone. In every one of them the folder git named for this one
still names this checkout, and that path is the whole identifier, so a list that could not be read costs the section
nothing but the spelling git would have listed. Both that folder and an entry that holds this one lie on one line, that
same fold aside, so the longer path is the inner, and the inner is the checkout; where git named the entry's own folder,
one above it, or a folded spelling of either, the entry decides and its path is the spelling git lists.

A plan **matches** a candidate when its frontmatter `workspace_decision` holds an absolute `worktree_path` that is a
spelling of that candidate's path, and its `branch_name`, where it holds one, is not another branch than the one git
listed for it. The path is the one identifier a plan is **found** by: a plan names a folder, and every candidate is a
folder. No branch ever earns a match, since a branch never says which checkout of it a session is in — a worktree-bound
plan of a clone that shares this one's origin, and so its state folder, carries this branch beside another checkout's
path, and counting it would show another task's progress as this session's — so a plan carrying a branch and no
`worktree_path` resolves to no session.
`branch_name` only ever takes a match **away**: where the worktree list carried a branch for that candidate and the plan
names a different one, the plan was written for another task, as switching an existing worktree to another task's
branch, or recreating a cleaned-up worktree at the same `--slug`, leaves behind, and its percentage or `done` marker is
not this session's. The branch costs nothing to read: `git worktree list` already carries it for the entry that decided
the candidate. Where either side names no branch — a detached checkout, as during a rebase; a checkout the folder git
reported for this one named, which names a folder and no branch; a plan with no `branch_name` — the path's verdict
stands alone.
A **spelling** of that path is the very same path, or one the filesystem answers for with the same existing folder:
git lists a worktree by its resolved path, while a plan carries the spelling its planner was given, and
`git.worktrees.dir` may point through a symlink, which `aidrian worktree new --plan` prints as it is configured.
Where the spellings differ at all, each is resolved **as written** — every symlink followed in turn, so a `..` is
taken after the links before it and never folded away as text first — and the existing folders they land on are
compared, as the filesystem holds them. So two spellings of one checkout are one checkout, while a spelling that
reaches another folder, one no folder answers for, and one with a component that is not there, which the filesystem
cannot traverse, each name another checkout. The plan's text reaches the filesystem only where the spellings differ,
and only to resolve it.
Neither comparison folds the text's case. A volume is the only thing that knows its own case rule — macOS and Windows
both mount case-sensitive volumes — so a difference in case is a difference like any other, and the question of
whether one folder answers for both spellings goes to the volume. Two folders named `Task` and `task` on a volume that
keeps them apart are two checkouts, and one folder a case-folding volume answers for under both names is one checkout,
without the comparison deciding either from the operating system.
A relative `worktree_path`, such as the prose real plans hold, is no path to compare; a value the frontmatter reader
refuses, and an empty one, name no path at all; and a plan of the `current_branch` or `new_branch` mode carries no
`worktree_path`, so it names no checkout and resolves to no session, whatever branch it was written on.
The scan lists the state folder's own `plans/`, the folder `aidrian plan` edits in, and reads the first 4 KiB of each
`.md` entry, no-follow, non-blocking, and only as a regular file this user owns: a plan's frontmatter block ends within
its first lines, so no whole plan is read to resolve one. It reads at most 512 entries, far above the largest real
folder, and reads the plan that resolved whole, under a 1 MiB cap.
The phase and the counts both come from that whole read, and the match is checked against it again: `aidrian plan`
writes a plan by replacing the file, so a plan selected from its head and replaced in the moment before the whole read
would otherwise give a phase from the revision that matched beside counts from the one that followed. A plan whose
whole text no longer names a candidate of the group that matched it is a read that could not finish, and the section
says so.
When two or more plans match within a group, the ones whose own `status:` is `complete` are dropped: a finished plan is
no longer the session's work, so a live plan of the same candidates is. Never by modification time, neither as the rule
nor as a tie-break: a plan's mtime records when any session on the machine last marked a slice or added a note, which
says nothing about whose work it is.
Where that rule selected the plan, its own `status:` is checked against the whole read too: a plan that crossed the
`complete` boundary between the two reads was selected by a status it no longer carries, and dropping the finished ones
would now leave none live, so it is a read that could not finish rather than a plan to count. Where one plan matched,
that status selected nothing, and the whole read is simply the answer: the single `complete` plan is not dropped.

What a failure does. The two shapes the sections share decide it, and which one each case gets:

| Case | What `progress` is |
| --- | --- |
| No plan resolves: `plans/` is absent or empty, no plan's `workspace_decision` names a candidate of any group and no mark names a plan there, every plan that names one is already `complete`, or no group holds a candidate at all — neither an entry of the worktree list nor the folder git reported for this one holds the current folder, and no row of the session's ledger names a worktree git still lists | Null, and **`errors` does not name it**: that is unsupported, not failed, as `worktrees.mergedNotCleaned` is for an origin the forge does not serve. Nothing was refused. Most sessions have no plan, and a readable plan that names another checkout has answered the question: it is not this session's. A plan whose path names this folder while its `branch_name` names another branch than the one this checkout is on is such a plan too: it was written for another task at this path, and refusing it shows nothing rather than a stale plan's progress. A plan of the `current_branch` or `new_branch` mode carries no `worktree_path`, so it names no checkout and lands here too, with nothing shown and nothing refused: a plan with no path is the shape this reader does not support, and it is the rare one, since task work is planned in a worktree and [issue-plan](agents-and-skills.md) records the path `aidrian worktree new --plan` printed. Where two or more plans match and each one's own `status:` is `complete`, dropping the finished ones leaves none live, and a finished plan is no longer the session's work, so the checkout stands as one no plan named; the single `complete` plan is not dropped, so a checkout with one finished plan and no other still counts it. |
| A plan is there that cannot be read: an entry that is no regular file this user owns, such as a folder, a symlink, or a named pipe; one whose frontmatter block has no closing `---` inside the 4 KiB read; one whose frontmatter the reader refuses; or a resolved plan past the 1 MiB cap, whose slices or `status:` lines the parser refuses, or whose whole text no longer names a candidate of the group that matched it, or whose own `status:` crossed the `complete` boundary where that status selected it among two or more matching plans, as a file replaced between the head read and the whole one does | What it could read — for a resolved plan whose own text failed, its name with no counts — and **`progress` in `errors`**, as `tickets` keeps the keys of its other rules: the read failed, and a reader that cannot read says which read failed rather than passing off an empty value as the answer. So one unreadable stale plan marks the section partial without blinding it to the plan that did resolve. |
| Two or more plans still match within one group once the `complete` ones are dropped | Null, and **`progress` in `errors`**: either could be the plan in force, and a count from the wrong one would be a guess dressed as a measurement. `aidrian plan` refuses a field held twice for the same reason. The refusal decides as a match does, so no later group is tried. In a marked group, every plan the session marked that is not `complete` counts as live, a plan it forgot or one whose slices are all still pending included, so an old mark can make the row refuse. The writer appends a row for every mark, and a repeat adds no name, since the group keeps one name a plan; repeats can bring on the compaction that drops another plan's only row. The snapshot ignores rows more than 60 seconds ahead of its clock, and an ancestor's rows count only up to its handoff time ([Marking a plan](project-folder.md#marking-a-plan)). A mark stops counting in four ways. Its plan's own `status:` becomes `complete`, through `aidrian plan set <file> --plan complete`, which needs every slice complete. Its plan file leaves `plans/`. Compaction at the record's 16 KiB cap drops its row. Or the session folder that holds the mark is [swept](project-folder.md#local-state), which happens once no write has touched it for 30 days. |
| The session's own `plans.jsonl` cannot be read, such as a named pipe, or `--session` names a session whose folder is refused, such as a symlink or one whose permissions changed, the scan holds a plan, and no earlier group has decided | Null, and **`progress` in `errors`**, as for the session's own `links.jsonl`: the file is a source of the answer. A refused folder is a read that failed, not a call with no `--session`, which names nothing. An earlier session's `plans.jsonl` that cannot be read ends the walk without a word. |
| A `--member` session's `plans.jsonl` cannot be read, or its folder is refused | What it could read: the group is built from the session's own marks and those of the members that could be read, and **`progress` in `errors`**, as an unreadable stale plan head marks the section partial. A member with no session folder marked nothing, and `errors` does not name it. |
| A mark names a plan that is gone from `plans/`, or a file there that is no plan of this shape | That mark is no candidate, and **`errors` does not name it**: the plan is gone, which answers the question, and the other marks of the group still decide. |
| The session's own `links.jsonl` cannot be read, so the candidates it names cannot be built, and no earlier group has decided | Null, and **`progress` in `errors`**, beside the `links` the same failure names: the file is a source of the answer, so a failure to read it is one this section says too. Where an earlier group has already decided, the file is never read and only `links` names it, since no row could have changed the answer. An earlier session's rows that cannot be read end the walk without a word, as they do for `links`: a refused ancestor and no further ancestor read the same. |
| `plans/` cannot be listed, it holds more than 512 `.md` entries, or the state folder is inside a checkout or not the user's own | Null, and **`progress` in `errors`**: above the cap the scan would have to stop early, and answering "no plan" from a listing it never finished would stand in for a read that never happened. |

A worktree list that could not be read is not one of these cases: the folder git named for this one still names this
checkout by path, which is the whole identifier, so the section answers as it would have and only `worktrees` names
the failure. The list is the same one read the `worktrees` section asks for, so a failed list is one failure, and no
git call is added. Without it no row can be confirmed, so the link groups hold no candidate and group 1 answers alone:
a row names a worktree by being the very path git listed, and a list that is not there lists nothing.

A file whose head does not open a frontmatter block at all is no plan of this shape: it carries no `workspace_decision`,
so it is no candidate, and that is no failed read. That is the one line between a plan that cannot be read and a file
that is not a plan.

`phase` is derived from the resolved plan's own fields alone, its frontmatter `status:` and its slice `status:` values,
and never from `prs`, so a `prs` that is null or stale cannot make it wrong. The first row that holds wins:

| `phase` | When |
| --- | --- |
| `done` | The frontmatter `status:` is `complete`. |
| `blocked` | The frontmatter `status:` is `blocked`, or any slice's is. |
| `planning` | The frontmatter `status:` is `open-questions`. |
| `in review` | There is at least one slice and every slice is `complete`: the plan's implementation is marked finished and the plan itself is not, so review and merge are what is left. |
| `implementing` | Any slice is `in_progress` or `complete`. |
| `not started` | There is at least one slice and every one is `pending`. |
| `null` | None holds: a plan with no slice whose own status names none of the first three rows, and one whose slices carry only words no command writes. |

What `slices` counts is what the caller declared, since `aidrian plan` checks nothing about who marks a slice, though it
records the session the host names ([Marking a plan](project-folder.md#marking-a-plan)): a slice status is a **marker a caller writes**, and no gate
checks it, so the count is of the slices **marked** complete, never work left or an estimate of it. A slice is marked
`complete` just before that slice's own commit, so the fraction saturates before review and merge, and the phase word
beside it is what reports that window. The cockpit's detail panel says it in the row itself,
`2 of 4 slices marked complete (50%)`.
The compact surfaces have no room for that sentence and drop the word: they say `2/4 complete`, and what carries the
guarantee there is the pairing, since a measure never draws without the phase word that reports the window.
`total` counts every `### Slice <id>` section the parser finds, the
`INTEGRATION-REVIEW` slice included: it is a slice of the plan and it is marked like one. A slice whose `status:` is
none of the four `aidrian plan` writes counts in `total` and in `other`, never in `complete`: reading `done` as complete
would be a guess about a word no command writes.
<!-- aidrian:decision id=plan-row-drop-marked status=confirmed class=product-behaviour domain=product date=2026-12-28 pr=1361 -->
<!-- aidrian:decision-old id=plan-row-drop-marked text="The compact surfaces say the word too, as `2/4 marked complete`: every surface says that the fraction counts the\nslices marked complete." -->
<!-- aidrian:decision-new id=plan-row-drop-marked text="The compact surfaces have no room for that sentence and drop the word: they say `2/4 complete`, and what carries the\nguarantee there is the pairing, since a measure never draws without the phase word that reports the window." -->

<a id="the-plan-row"></a>**What the row shows behind the phase word.** Three of the phases force the fraction: `not started` holds only while
every slice is `pending`, so it is always 0/N; `done` comes only from a frontmatter `complete`, which
`aidrian plan set --plan complete` writes once every slice is complete; and `in review` is the window where every slice
is marked complete and the plan itself is not. There the fraction restates the phase word and carries nothing, so the
row shows the most informative measured fact the stage has instead. Every surface draws the same measure, the plugin
derives none of it from another section, and the row is **not** a completion estimate: review rounds have no
denominator, so there is no single number for how much of a task is left.

| `phase` | Measure | Why |
| --- | --- | --- |
| `not started` | `4 slices` | The fraction is forced to 0/N, so the number left to report is the task's size. |
| `implementing` | `2/4 complete` | Free, and the measure. |
| `blocked` | `1/4 complete` | Free: a plan can be blocked at any point. |
| `planning` | `0/4 complete` | Free: `open-questions` fixes no slice's status, so a planning plan may hold complete slices. |
| `in review`, tied to a pull request | `round 2 · 3 open` | Forced to N/N; the review loop's own numbers are what is left ([Review stage](#review-stage)). |
| `in review`, tied to none | `4/4 complete` | Forced, and nothing proves the review is this task's ([The tie](#the-tie)). |
| `done` | `4 slices` | Forced to N/N, so the task's size again. |
| `done`, with `complete` below `total` | `1/2 complete` | **Not** forced: the fraction is the one place the discrepancy shows. |
| any, with no slice | nothing | The phase word stands alone. |

A `done` plan whose completed count differs from its total is the one case where that phase word does not force the
fraction: the frontmatter `status:` can stay `complete` after `aidrian plan set` reopens a slice
([Marking a plan](project-folder.md#marking-a-plan)), `phase` is still `done`, and the row keeps `1/2 complete` on
every surface, since `done · 2 slices` would hide the slice that is not complete. The ruling that dropped the count
where the phase forces it reaches no count the phase does not force.

At `in review` the review measure draws only when `review.tied` is true and `review.round` is above 0. Where `review`
is null, its read failed, the record holds no round yet, or nothing proves that pull request is this plan's own work
([The tie](#the-tie)), the row falls back to `4/4 complete`, which is true though uninformative, and the failure, where
there was one, is reported through `errors` alone: **no surface ever prints a round or a finding count it did not
read, nor one measured on another task.** Behind `round N` comes the one fact of the record's `stage`, `3 open`, `1 owed`, `head moved`,
`stopped`, or `reviewed`, and nothing at all for a `null` stage. The round's cap is on no surface behind the round:
the engine's cap is the base branch's and `github.extraRounds` can lift it, so `round 2 of 10` would read as a
denominator it is not, and `round 4 of 3` as a broken count.
`N owed` carries no noun, which parallels `N open` and needs no plural agreement.

**No compact surface draws a percentage.** A percentage and the fraction encode the same number twice, and at the
three to six slices a real plan holds it moves in 25% jumps while reading as continuous. The one place it is drawn is
the cockpit's detail panel ([Optional terminal cockpit](providers/opencode.md#optional-terminal-cockpit)), which has
room for the full sentence, `2 of 4 slices marked complete (50%)`, and omits the percentage for a `done` plan:
finished plans are kept as the durable record, so a `100%` of one would read as a live task that has just finished.

**Run time.** Every git call the snapshot starts, those of finding the project and its state folder included, is
killed outright at git's 2 s limit, even one that ignores SIGTERM, and once one is, the later ones of the
same run give up at once, but for the worktree list, which has its own 2 s. With the 4 s forge budget, a run takes at
most about 8 s past its own reading. A caller, such as a status line command, sets its timeout above that, or kills
the snapshot's whole process group, since a forge command it started may outlive it. No read of the state folder
waits: a named pipe, or any other entry that is no regular file, at the lesson inbox or the audits triage file fails
that section at once, as at a cache file or the ledger of the session's folder, and so does one in `plans/`.
The progress section starts no process of any kind, so it moves neither arithmetic: it reads one directory listing, at
most 512 heads of 4 KiB, and the one plan that resolved, whatever its candidate groups, and takes the session's checkout
from the worktree list the `worktrees` section already read and the worktrees it created from the rows the `links`
section reads, each file of them read once a snapshot however many sections ask for it. It also reads the
`plans.jsonl` of the session, of each `--member` session, and of each handoff ancestor, each at most once a snapshot and
only when groups 1–3 decided nothing and the scan holds a plan ([Marked plans](#marked-plans)).
Matching those plans against those candidates asks the filesystem where a spelling lands **once a spelling a snapshot**,
over every group and the whole-text recheck of the plan that matched, and a plan whose path is a candidate's own
spelling asks nothing at all: a folder of retained plans against the worktrees a session created costs plans plus
checkouts, never plans times checkouts.
The review section lists no folder at all, and the record itself costs no process: it reads one record file pair, named
from the `prs` row the snapshot already read ([Review stage](#review-stage)). It starts **one** process, and only in
one case: where the plan resolved through a checkout other than the one origin was already read in, the section spends
one more `git remote get-url origin`, in that checkout, for the tie's other half ([The tie](#the-tie)). Where the plan
resolved through the checkout origin was read in, where no plan resolved, and with no pull request to read a record
for, it starts none. The read is **deferred to the point the tie needs it**, past every half of the tie that costs
nothing — a plan branch, an entry whose head branch and repository a reader may compare, and those two branch names
being one name — so a session whose ledger names no pull request, whose pull request has no record here, or whose pull
request is on another branch pays for it on no refresh, however its plan resolved. That also keeps a lookup no tie
would use from stopping this run's later git calls, the `tickets` section's branch read among them.
That second read is for the one checkout a plan resolved through, never one per candidate
checkout, and it adds nothing to the run's bound above: it names no limit of its own, so once a git call of this run
has been stopped it gives up at once with the rest.

**The line.** `--line` prints one line of plain text, its segments that hold something joined by ` · `, or an empty
line: first the sections `errors` names, `⚠️ unavailable: decisions`, or `⚠️ unavailable: every section` when it names
every one of them, where no name is left to lose, so a section whose read was refused never reads as one that is
genuinely empty, and a snapshot with nothing readable never reads as a clean session with nothing to report; the names
are the refusal's own, so a cause that reaches one section names one and a cause that reaches all of them says so.
The sections that did read still show, after it. It is the line's form of the cockpit's `Unavailable or partial` row.
Then the handoff, once the session made a model call (`1.4x` at `quiet`; `1.8x · handoff worth it if 60+ calls left`
at `offer`, `due`, and `reminded`, where the number is the first whole call count above the break-even, `N`, and the
ratio stands alone without one,
and only the mod's band tells `offer` from the other two, by color;
`handoff now` at `ceiling`; and ` · armed 1/3` while a continuation is armed), then the pull requests, `PRs ✓2 ✗0 ⏳1 · #12, #34, #56`, when `prs` holds an entry (the counts, then the first five
numbers, then `+N` for the rest and any with no number; `3 PRs · ✓2 ✗0 ⏳1` with no number to list; when the numbers
come from more than one repository, each carries its repository's letter, `PRs ✓1 ✗1 ⏳0 · a#42, b#42`, `a` the first
when their hosts and paths are sorted, and a pull request with no number takes none; the segment is at most 58
characters, and lists fewer numbers and a larger `+N` rather than cut one), then
`📥 1 P1 · ⚖️ 2 decisions · 🧹 1 worktree · 🔎 3 findings`, each part only above 0, and last the resolved plan's
progress, `📋 implementing · 2/4 complete`: the phase word, then the measure that phase calls for
([What the row shows behind the phase word](#the-plan-row)). It goes last, so
the check counts still come first and a narrow terminal still cuts numbers and never a failure. Where the phase forces
the fraction the measure is something else: `📋 not started · 4 slices` and `📋 done · 4 slices` show the task's size,
and `📋 in review · round 2 · 3 open` shows the review loop's own numbers, falling back to `📋 in review · 4/4 complete`
where no round was read. No percentage shows on this line at all. The measure never shows
without the phase word; with no slice the word stands alone, `📋 planning`, and with no phase word the segment is gone,
so no surface shows a measure by itself. The pull request summary counts pull
requests, not checks: `✗` one with a failed check, `⏳` one with a pending check and none failed, `✓` one whose checks
all passed or were skipped; one with no check counts in none. A merged or closed pull request is in no count, number,
or `+N`, and the segment is gone once none is left; `--json` still lists it, and the letters still count its repository.
Every string from a file name, a cache, the ledger, or a forge loses its control, format, separator, and surrogate characters and is
cut by code point, and neither output writes an escape sequence or any C0, C1, or DEL character but the final line feed.

### Review stage

`review` reports **this machine's** [review record](review.md) for one pull request. Under the default
`review.record: "comment"` the authoritative copy of that record lives in a summary comment on the pull request, which
the snapshot does not read: reading it would need a forge call, and this section makes none. Under `"local"` the file
on this machine is the only copy. So under either setting the section answers for this machine alone, and a pull
request another machine reviewed shows here as no record rather than as somebody else's review.

The pull request is the **newest own open supported** entry of `prs`: not an earlier session's (`inherited` is not
true, since an inherited pull request's review belongs to the session that opened it), `state` `open`, since a review
is owed only on an open pull request, and not `unsupported`, since such a row names no forge the review engine serves.
The entries come newest first, so that is the newest, and exactly one record is read however many pull requests the
session's ledger names: the row has room for one, and reading more would multiply the only read this section makes.
The record file is named from that entry's repository and number, `pr-<N>-review-<owner>--<name>.json`, with the old
name `pr-<N>-review.json` read beside it, so **no folder is listed**: the records folder holds every pull request this
machine ever reviewed, plus its lock and backup entries, and a listing of it per status-line render is the cost this
section is shaped to avoid. Each file is read no-follow and non-blocking, and only as a regular file **this user
owns**, with one hard link and at most 2 MiB, the review engine's own per-file bound. The owner is this section's own
requirement, which it passes to that reader: the reader asks for none by default, since a state folder written under
another user id, as a container run or a differently owned checkout leaves, would otherwise read as no record for every
one of its callers at once, and this section, which decides what three surfaces show, asks for this user's.
**Every one of those conditions is judged on the descriptor the record is read from**, through one `fstat` of it. A
check by name and a read by name would be two calls, and an entry created or replaced between them hands the reader a
file the check never saw; on one descriptor there is no such window, so a `reviews/` folder another local account may
write can supply this section no record at all — neither one that sits there, nor one planted while the snapshot runs.
That name needs the entry's own repository, so **an entry whose `repo` is no repository has no record here**: the
entries hold bounded text for it, and a cached one can carry a name such as `notes`. The engine's reader answers a name
like that with the newest record of that *number* from **any** repository, which it finds by listing the folder, and
the tie reads the entry's `headRepo` rather than this field, so such an entry can tie and put another repository's
stage and round under this plan's phase word. The section refuses the entry instead, as unknown is no tie on the origin
side: that keeps the listing out of the one path that had it, and this field as the only thing the record is named by.

A record under that old name counts here only where it **names the entry's repository itself**. One that names no
repository belongs to whichever repository that folder's origin was, and the engine's own reader serves such a record
to a reader of origin's repository; this section may start no git call, so it can establish no origin and passes none,
and such a record is then read for nobody rather than for whichever repository the entry happened to name. Without
that, in a checkout with a fork and an upstream, an old origin record for #7 would show as upstream #7.

| Key | What it holds |
| --- | --- |
| `pr` | The pull request's number. |
| `repo` | Its repository, as the entry of `prs` carries it, `owner/name`: the number alone names a different pull request in every repository, so every surface that shows the record names both ([The tie](#the-tie)). |
| `tied` | Whether the record's pull request is proven to be the resolved plan's own work: its head branch is the branch of the checkout that plan resolved to, in the repository that checkout fetches from. False where no tie could be established ([The tie](#the-tie)). |
| `stage` | The one word for how the review stands, from the ladder below, or null. |
| `round` | How many rounds the record holds. `github.extraRounds` can grant rounds past the cap, so this can be above `maxRounds`. |
| `maxRounds` | The working copy's `github.maxReviewRounds`. It is a mutable upper bound, **not a denominator**: the review engine takes the cap from the base branch and can lift it with `github.extraRounds` and with granted rounds, so a valid review can stand at round 4 under a configured 3. No surface writes it behind the round; the cockpit's panel names it `this working copy's cap 10`. |
| `open` | The open finding count of the last round, when that round is for the pull request's current head and left some; else null. |
| `owed` | How many requested reviews are neither answered nor moved to another repository's record. |
| `outcome` | The recorded `outcome.status`, such as `fix_required` or `received`, or null when no step recorded one. |
| `headMoved` | Whether the recorded outcome is for a commit that is no longer the pull request's **current** head: true, false, or **null** when either head is missing, which includes an entry that is not `fresh`, whose head is the last answer's and no current head. |
| `fresh` | Whether the pull request's own `prs` entry is this snapshot's own answer, so the head below was read in this window: false where that entry carries `stale`, which a forge refresh the budget or the forge itself refused leaves behind. |

`stage` is derived in the plugin, so every surface agrees on the word, exactly as `progress.phase` is. The first row
that holds wins:

| `stage` | When |
| --- | --- |
| `head_moved` | `fresh`, and `headMoved` is true: the recorded outcome is for a commit the pull request no longer carries. It leads because it is a guard on the rows below it, not an extra: there the open count and the outcome word both describe a commit a reviewer would no longer see. |
| `open` | `fresh`, and `open` is above 0: findings are open on the current head. |
| `owed` | `owed` is above 0: a requested review is unanswered. |
| `stopped` | `fresh`, `headMoved` is false, and `outcome` is `round_limit`, `blocked_quota`, or `incomplete`: the loop stopped on that head without a verdict. |
| `reviewed` | `fresh`, `headMoved` is false, and `outcome` is `received` or `none_needed`: nothing is left to review on that head. |
| `null` | None holds. |

**Every word but `owed` asserts something about the pull request's current head, so each needs the head it rests on to
have been read — `head_moved` included, though it leads the ladder.** `owed` rests on no head at all: a requested review
is unanswered whatever the branch carries.

`open` needs `fresh` alone, since the count is already matched against the entry's own head. `stopped` and `reviewed`
need `headMoved` false besides, because the outcome word describes the commit the outcome names.
**`headMoved` is null, never false, when either head is missing**, and no `head_moved` is ever derived from a null: a
head that was not read is an unknown, not a match, in either direction. Either side can be missing — a record with no
outcome yet, an entry a cache an older plugin wrote with no `head`, an `unsupported` entry, which nulls every key the
forge would answer, and an entry that is not `fresh`: there the entry's `head` is the head of the last answer the forge
gave, which a push may have replaced, so there is no current head to compare the record against. Without that, a push
and a review that moved the record on to commit B, with the entry still holding the cached commit A, would report
`head moved` for a head that may be current — and that word leads the ladder, so it would outrank a valid `owed`.
An unknown never reads as a match in either direction, so such a record reports neither `head_moved` nor `reviewed`.
The two commits are compared allowing a short prefix of 7 or more, the review engine's own rule.
The pull request's `head` is as fresh as the `prs` cache's own minute, like every other number this section and the
`prs` section read, so within that window `headMoved` can be one push behind: a `head_moved` can arrive a minute after
the push that moved the head, and until it does the open count and the outcome word are shown for the older commit.
A refresh that **failed**, though, keeps the previous head across window after window, and that is what `fresh` closes:
there the entry is `stale`, `headMoved` is the unknown rather than a comparison against a cached commit, every word that
calls the record current is withheld, `head_moved` among them, and the row falls to `round N` alone or to `owed`, which
rests on no head. The compact surfaces have no room to say why, which is what going quiet says; the cockpit's
detail panel adds `head not re-read` before the numbers.
Where `fresh` holds, the cache's own window is the only thing left open, and the section adds no read to shorten it.

What a failure does. The two shapes the sections share decide it, and which one each case gets:

| Case | What `review` is |
| --- | --- |
| No own open supported entry in `prs`, or `prs` is null because the call passed no `--session` | Null, and **`errors` does not name it**: that is unsupported, not failed. Most sessions have no pull request, and a call with no session read nothing that could fail. |
| The entry's own `repo` is a name no reader may compare, as a cached entry's bounded text may be | Null, and **`errors` does not name it**: the record is named by that repository, so an entry that names none has none here, and the reader is never asked for the newest record of that number from any repository. |
| This machine keeps no record file for that pull request | Null, and **`errors` does not name it**: the pull request has no review record here, which is an answer. A record another machine holds under `review.record: "comment"` lands here too, since the snapshot reads no comment. A file that parses but carries no record of that pull request — another `version`, another number, a missing `rounds` — lands here as well: that is the review engine's own verdict on the file, the one every reader of a record gives it, and the snapshot does not overrule it. |
| The record file is there and cannot be read at all: owned by another user; not a regular file, such as a named pipe or a symlink; more than one hard link; past 2 MiB; or not JSON | Null, and **`review` in `errors`**: the read failed, and a reader that cannot read says which read failed rather than passing an absent record off as the answer. |
| `prs` failed, so the section cannot name a pull request, including a session id that fails `SESSION_ID` | Null, and **`review` in `errors`**. Unlike `tickets`, which keeps the keys of its other rules, this section has one source, so a bare null would read as "no pull request". |
| The state folder is inside a checkout, or is not the user's own, or its `reviews/` resolves inside one | Null, and **`review` in `errors`**, as `lessons`, `audits`, and `progress` are. |

<a id="the-tie"></a>**The tie.** The two halves of the plan row come from two independent sections: the phase from the plan that resolved
to a checkout, the review from the newest own open pull request the session's ledger names. A session working on plan A
can touch pull request B — the ledger records every pull request a session touches — so **a measure may replace the
fraction only where the record proves the two are the same task**, and `tied` is that proof:

| `tied` | When |
| --- | --- |
| `true` | The pull request's `headBranch` is the branch of the checkout the `progress` section resolved its plan to, **and** its `headRepo`, the repository that branch lives in, is the repository **that checkout** fetches from: three values the snapshot read, a branch each side and origin's own. |
| `false` | Anything else, a tie that could not be established included: no plan resolved, a plan whose checkout is on no branch (a detached `HEAD`, or a checkout git named by folder alone), an `unsupported` entry, an entry from a cache an older plugin wrote with no `headBranch` or no `headRepo`, an entry whose `headBranch` or `headRepo` is a name no reader may compare, a checkout with no origin or an origin read that failed, and a `progress` read that failed. |

The branch is the tie because it is what both sides are keyed by: a plan is resolved to a checkout and refused by the
branch that checkout is on ([Plan progress](#plan-progress)), and the entry names the branch its head sits on, so where
those are one branch of one repository the review is a review of this plan's own work. The branches are compared case
for case, as git spells both: refs differing in case are distinct refs.

**A branch name alone is no tie.** A session on `feat/x` can touch a pull request of another repository whose source
branch is also `feat/x`, or one whose head is a fork's `feat/x`, and either would match this plan's branch though the
two share nothing. So the entry's `headRepo` — GitHub's `headRepository`, already on the fragment the one batched read
sends and already what a branch lookup matches on, so it costs no further call — must be the repository origin names
for the checkout. That is the half of the tie that says *whose* `feat/x` the pull request is on. Its path is compared
ignoring letter case, as GitHub's paths ignore it, and its host as each side spells it. Origin is read once a snapshot
in the checkout git named for the folder it runs in: [the worktrees](#the-snapshot) section reads it there for the
repository whose merged heads it asks for, and where the plan resolved through that same checkout this section takes
the answer that read left rather than starting one, so the tie costs no call of its own.
The repository is the **last** half read, after the branches have already matched, so on any refresh a tie that fails
on an earlier half — no record read, no plan resolved, a name no reader may compare, two names that differ — asks
nothing of git. Two matching names are no proof of one repository, so where they do match the read runs, and the tie
can still fail on what it answers: a plan whose checkout fetches from `acme/fork` and a pull request of `acme/notes`,
both on `feat/x`, end at `tied: false` after that read (`test/session-snapshot-links.test.mjs`)
([The snapshot](#the-snapshot) states what the section costs).

**One origin read answers for one checkout.** Git resolves origin per checkout — a worktree's own config, an
`url.<base>.insteadOf` rewrite in it, an `includeIf "onbranch:"` — so a main checkout that fetches from `acme/notes`
and a linked worktree that fetches from `acme/fork` give one branch name two source repositories.
So a plan resolved through **another** checkout costs one more `git remote get-url origin`, in that checkout itself:
one read, for the one checkout a plan actually resolved through, never one per candidate checkout, and none at all
where the plan resolved through the checkout origin was already read in. Without it an orchestrating session in the
main checkout, whose plan resolves to a worktree it created ([Plan progress](#plan-progress)), ties that plan to
nothing **however ordinary its setup** — both checkouts fetching from the one repository, the pull request on the very
branch the plan names — and the row falls back to `4/4 complete` throughout review, for the one session the plan row
exists for. The read is bounded and its failure is safe: a read that failed, and a checkout with no origin, leave the
repository unknown, which is a tie that cannot be established, and so no tie.
<!-- aidrian:decision id=tie-origin-second-read status=confirmed class=product-behaviour domain=product date=2026-12-29 pr=1361 -->
<!-- aidrian:decision-old id=tie-origin-second-read text="The snapshot reads origin in the checkout git named for the folder it runs in, and starts no call per candidate\ncheckout, so the repository of any other checkout is **unknown**: an orchestrating session in the main checkout whose\nplan resolves to a worktree it created ([Plan progress](#plan-progress)) ties that plan to nothing, and the row keeps\nthe plan's own fraction. That costs the review measure alone, and it is the only safe direction: a pull request of the\ncheckout's repository on a same-named branch would otherwise put another task's round and finding counts under this\nplan's phase word." -->
<!-- aidrian:decision-new id=tie-origin-second-read text="So a plan resolved through **another** checkout costs one more `git remote get-url origin`, in that checkout itself:\none read, for the one checkout a plan actually resolved through, never one per candidate checkout, and none at all\nwhere the plan resolved through the checkout origin was already read in. Without it an orchestrating session in the\nmain checkout, whose plan resolves to a worktree it created ([Plan progress](#plan-progress)), ties that plan to\nnothing **however ordinary its setup** — both checkouts fetching from the one repository, the pull request on the very\nbranch the plan names — and the row falls back to `4/4 complete` throughout review, for the one session the plan row\nexists for. The read is bounded and its failure is safe: a read that failed, and a checkout with no origin, leave the\nrepository unknown, which is a tie that cannot be established, and so no tie." -->

**A tie that cannot be established is no tie**, never a tie assumed from an ordinary session: that is the one reading
that puts another task's numbers under this task's phase word. A pull request of the checkout's repository on a
same-named branch is exactly what the repository half rules out, which is why it is read for the checkout the plan
resolved through and not for the one the session happens to run in.

Where `tied` holds, every surface draws this section as part of the one plan row, at the `in review` phase alone, where
it replaces a fraction that phase has already forced to N/N
([What the row shows behind the phase word](#the-plan-row)): `stage` and `round` are what the compact row shows.
Where it does not, the compact row keeps that fraction and says nothing of the review at all.
`maxRounds`, the exact `outcome`, and `owed` show in the cockpit's detail panel either way, under the pull request's own
**repository and number**, `acme/notes#1348`: the panel is the whole of what an untied record shows, and a number alone
names a different pull request in every repository.
`review` itself is reported in `--json` whatever `tied` says: the record was read, and which task it belongs to decides
where it may be drawn, not whether it was read.

## The cost model

All costs are in input tokens of the model of the session's last main-session call.

| Symbol | What it is |
| --- | --- |
| `C` | The context of the last main-session call: input, cache read, and cache write together. |
| `W` | The context of the first main-session call: the system prompt, tools, and project instructions a fresh session reads too. |
| `B` | What a fresh session reads to resume, this project's own ([Resume tokens](#resume-tokens)); 44,000 tokens until it is measured. |
| `H` | The calls the long session spends writing the brief, 8. |
| `m` | The model's cache-read multiple of its input price, from `priceFor` in `lib/model-prices.mjs`; 0.1 when the model sets none or is unknown. |
| `k` | The cache-write multiple: 2 when the session writes 1-hour cache, else 1.25 for 5-minute cache. |

- Cost ratio `r = C / (W + B)`. The multiples cancel out, so `r` does not depend on the model.
- Handoff cost: `k × (W + B)` to build the fresh session's cache, `5 × 3,000` for the brief's output,
  and `H × m × C` for the calls that write the brief, which run only on the handoff path.
- Break-even calls `N = handoff cost / (m × (C − W − B))`, defined only when `C > W + B`.
  A transcript with no usage, or with `C ≤ W + B`, never fires the cost trigger.

Output tokens and subagent calls cost the same either way, so the model leaves them out.
`N` is an estimate: `B` and `H` are medians over many sessions, not this session's numbers.

**Where the constants come from.** They were measured over one machine's Claude Code transcripts:
405 sessions that ran `session-handoff`, and 105 that began with `session-continue`.

- `B`: a fresh session's context grew by a median of 43,985 tokens before its first edit or dispatch,
  quartiles 30,542 and 82,407.
- `H`: a median of 9 main-session calls from the `session-handoff` skill call to the end of the session,
  quartiles 7 and 47; the top quartile kept working after the brief.

### Resume tokens

`B` is per project, since a project whose resumed sessions read large docs costs more to resume.
`resumeTokens` in `lib/resume-tokens.mjs` picks it, and the Stop hook, the plan offer, and the snapshot all take it
from there, so none disagrees with another:

1. `session.handoff.resumeTokens` in config.json, when set: a whole number above 0.
2. Else the median of this project's samples, once there are 5 or more from the last 30 days.
3. Else 44,000.

A sample is one session that resumed from a brief: the context of its first model call that edits a file or
dispatches an agent, less the context of its first model call, the way the 44,000 was measured. A call counts by its
result: one a hook or the permissions refused, or that failed, is not where work began. A session resumed from a brief
when, before that call, it ran the `session-continue` skill, as a Skill call that did not fail or a typed command, or
started with a `Handoff continuation:` block before its first model call, in its first prompt, which is the first
message of a background start, or in context a SessionStart hook added, which a clear's delivery writes. So typed
resumes count too, and a later prompt, or another hook's context, that quotes the block does not.
The Stop hook records each session's sample once, at the first stop after that call, whatever `mode` says, read from
the session's own transcript, which it already holds: a transcript that names neither the skill nor the block is not
parsed, and the parse stops at the first such call. The samples live in `<state>/resume-tokens.json`, the newest 50 by
the time of the call each measured, each with its session, written as a new file renamed over the old. So a long
session read again after its sample left the 30 days, or the newest 50, falls out again at once, and a call with no
time, or one already past 30 days, is not kept.
Two sessions that record at the same moment may keep one sample of the two.
The file is read only when it is this user's own regular file, no link, that no other user may write, at most 64 KiB,
in a state folder inside no checkout of the repository, so no branch supplies it, that it and every folder above let no
other user replace ([Local state](project-folder.md#local-state)). The hooks and the snapshot hold it to the same rule,
`samplesFolder`. Any other gives no samples, so `B` is the config value or 44,000.
A read is one small file, so no stop and no snapshot scans transcripts. The samples come
from Claude Code transcripts only, never from a host's usage lines: the host adapter's `capabilities.workTools` names the edit and dispatch tools, and a
host with no transcripts records none. Reading them needs no session history, only the project's state folder; OpenCode
Stop's cost estimate, from a complete usage history or from a context sample with the first call's context, prices a
resume with this same project `B`, by the order above: the config value, else the median of the eligible samples
Claude Code saved for the project, only when `resumeTokens` is unset and 5 or more are eligible, else 44,000.
`aidrian session snapshot --json` shows the value in use as `handoff.resume`.

## Config

```json
"session": {
  "handoff": { "mode": "ask", "costRatio": 2, "maxTokens": 0, "continue": "none", "maxChain": 3, "resumeTokens": null, "models": {} }
}
```

| Key | Meaning |
| --- | --- |
| `session.handoff.mode` | `"ask"`, `"auto"`, or `"off"`: what the reminder and the plan offer do. |
| `session.handoff.costRatio` | The cost ratio of the first firing, a number of 1.1 or more; the reminder comes back once the ratio doubles since its last firing in `ask` mode, or climbs a step of `max(costRatio − 1, 1)` in `auto`, never below `costRatio`. |
| `session.handoff.maxTokens` | A ceiling on the context, in tokens, that fires on its own and doubles; `0`, the default, is off. |
| `session.handoff.continue` | How the session goes on after its handoff: `"none"`, `"clear"`, `"compact"`, or `"background"`. The default follows `mode`: `"background"` with `mode: "auto"`, else `"none"`; a value set here wins. A route the host cannot do falls back to `"none"`; which routes each host does is its adapter's `capabilities.handoffContinue` ([Adding a host](providers/adding-a-host.md)). |
| `session.handoff.maxChain` | How many handoffs in a row a session may continue before a person looks, a whole number above 0, or `"unlimited"`; `3` by default. `"unlimited"` leaves the background route's [progress check](#the-progress-check), and the 10,000 continuations a chain floor records, to stop a chain. |
| `session.handoff.resumeTokens` | `B` of the cost model, a whole number above 0, which wins over the measured value; `null`, the default, measures it ([Resume tokens](#resume-tokens)). |
| `session.handoff.models` | The model and effort, per host, a background continuation asks for when the handing-off session tells none; `{}` by default ([Handoff models](config.md#handoff-models)). |

Most projects set only `mode`. A config written before these settings became a group still loads, with an error from
`aidrian check` and every `aidrian` command:

| Old key | Now |
| --- | --- |
| `"session": { "handoff": "off" }`, or `"ask"`, `"auto"` | `session.handoff.mode`; the hooks keep honouring the mode until it moves. |
| `session.maxTokens` | `session.handoff.maxTokens`, now off by default; the old value is not carried. |
| `session.maxCalls`, `session.maxHours` | Gone: neither measures cost. Delete them. |

A project that adopts the group sets `requires.aidrian` to the release that ships it ([Plugin version](config.md#plugin-version)).

## Prepare a checked brief by hand

After a passing check and attended `continue: none`, `session-handoff` runs `aidrian handoff prepare-command BRIEF`.
This read-only command checks the stamp and prints the optional preparation command with the shell-quoted absolute path.
The skill shows that command after the default slug instructions. Automatic and unattended routes skip this step.
It never runs preparation. The Human can prepare and review the copy privately.

From the trusted checkout, run `aidrian handoff prepare BRIEF` with the path to one
regular file directly in the project's `handoffs` folder. This shared CLI command needs
no host route. It uses that file even when another session wrote a newer brief.
Symlinks, an untrusted store, a missing or expired check stamp, or changed bytes stop
preparation. Run `aidrian handoff check BRIEF` again if the check is no longer current.

Preparation saves a private copy (`0600`) at `<state>/continued-<sha256>.md` and
verifies it without printing the brief. Only one writer can create it. An existing
copy, even an incomplete one, stops preparation and stays untouched.
If the original output was lost, repeat preparation with the same checked brief.
It still exits 2 with empty stdout. The local verification command appears on stderr
only if the existing copy grants no permissions to group or others, passes verification,
and matches the brief byte for byte. Preparation never changes permissions or repeats
the resume prompt on refusal.

For both new and identical private copies, run the printed `aidrian handoff verify`
command locally. Stop on failure or incomplete
output. Review the printed brief before pasting `Run session-continue --checked <sha256>`
with the printed digest into a fresh trusted local session in the same checkout.
Preparation starts no session and sends no prompt.

## The skills

- The default first message uses the slug. `session-continue` picks the newest brief whose name contains it,
  so `login` can select a newer `login-tests` brief. When resuming by hand, the Human can replace the slug
  with the intended brief's exact `.md` path. That selects the file but cannot verify its contents.
- For a separately prepared manual copy saved
  directly under the project state folder, review the output of
  `aidrian handoff verify <copy> <sha256>` locally. In a fresh trusted session in the same
  checkout, paste the preparation's exact `Run session-continue --checked <sha256>` request instead of the slug.
  The skill verifies `continued-<sha256>.md` again, uses the printed brief, and stops if
  verification fails. This is a typed resume. It starts no background session.
- `session-handoff` writes the brief into `<state>/handoffs/`, where `<state>` is the folder `aidrian state` prints.
  It writes one only when the Human allowed it: the Human asks, a run's `--handoff` flag asks, or `mode` is `"auto"`.
  The brief says under its title that it is an agent's advice, not a spec, and `aidrian handoff check` fails one that does not.
  It is written from the skill's `references/brief-template.md`.
  When the session hands off now, at the reminder, the plan offer, a usage-limit warning, or the Human's request, its
  continue step runs [the gate](#the-gate) after the check: `continue: none` prints the resume instructions, and a
  route tells the Human the `say:` line, after the `fallback:` line when the gate fell back to the clear route.
  A checkpoint brief that a running skill writes and works past skips it. Its first step runs `aidrian handoff route`
  and settles every running agent unless the route is `none` or `compact`: on the clear route a turn after the gate cancels the
  continuation, and on the background route it runs beside the new session.
- `aidrian handoff check <brief> [--prior <brief>]` holds the brief it checks to what a resume needs, since after a
  continuation the brief is all the new session has. It exits 1, with one finding each, for:
  - a required section that is missing or empty: `## Objective` with a line of text, `## Current state` with a
    `Worktree:` value and a `Branch:` value, `## Still running` and `## Open risks and questions` with a line of text
    (`None.` when there is nothing), and `## Next steps` with a numbered item at the start of a line.
    A heading matches by its first words in any case, so `## Next steps (ordered)` counts; a line inside a code fence does not.
  - a Next steps section that runs a skill only a person can start, one whose `SKILL.md` frontmatter sets
    `disable-model-invocation: true`, such as `autopilot`, named as `/aidrian:<name>`, `/<name>`, or the `<name>` skill,
    in any step, a fenced step body included, since a continuation runs them all. The Skill tool of the session that resumes the brief refuses it,
    so a continuation would stop there; the gate starts none for a brief that fails the check. A file such as
    `/autopilot.md` is not counted, and any mention is, one for a person to type included: a person's part goes under
    Open risks and questions, or the Human resumes the brief and types the skill.
  - a header, the text above the first section, with no `Supersedes:` value. A value that begins with `none` names no
    brief; any other value names one, and when no superseded brief is found, nothing was compared, which is a finding:
    run the check again with `--prior <that brief>`.
  - a backticked identifier of the superseded brief's Decisions locked, Gotchas, Next steps, Key paths, or Open risks and
    questions that the new brief names nowhere. Current state, Still running, and Done are not compared: they hold
    state, which the next session reads fresh.

  The superseded brief is held to nothing: a brief of any older format compares as it is. It is `--prior`, else the
  snapshot in `<state>/handoffs/.prior/<name>` that `aidrian handoff snapshot` took before a refresh, else the newest
  other brief of the same slug. A passing check keeps the brief that passed as that snapshot, so the next check of the
  file compares with what last passed; a copy the disk refuses changes neither the output nor the exit code.
  A project run's driver brief, `<date>-project-<run>.md` right in the handoffs folder of a state folder that keeps the
  run `<run>`, takes as its prior only a brief whose sha256 a handoff row of the run's ledger records
  (`aidrian project handoff`): the snapshot first, then each other brief of the slug, newest first, and none when no
  such brief is left. Another session may have written a file there, and the check would ask the driver to carry its
  steps; so a refresh compares with the last brief the driver handed off, and `--prior` still names any other.
  A `--prior` that is the brief itself exits 2 for both `check` and `snapshot`: its earlier text is gone. Same file
  means the same device and inode, so a symlink, a hard link, and a letter-case variant on a case-insensitive disk count.
  A header that names this same file, with no snapshot to compare, is a finding the session tells the Human.
  `snapshot` replaces nothing, so a snapshot taken after the write never copies the new text over the good prior.
  It writes only a vacant name, by a hard link from a temporary file of a random name in `.prior/`, and an entry
  already there is kept with exit 2 unless it is a regular file with the same bytes, which exits 0 with no write:
  - other bytes: keep that snapshot, write the brief, and run `aidrian handoff check`, which compares with it;
    remove it only when that prior is known to be wrong.
  - a snapshot it cannot read: restore read access to it, or run `aidrian handoff check` with `--prior` naming a
    known-good readable brief.
  - a link, a folder, or any entry that is not a regular file, and a hard link to the brief itself: remove it, and
    run `snapshot` again.

  Only a passing check replaces the snapshot, by a temporary file renamed over its name, so a link planted there is
  replaced, never written through. A check that passes while a `snapshot` runs can still replace what that `snapshot`
  just kept or wrote; both write only a brief the session holds.
  The promise to keep the prior holds for one `snapshot` of a brief at a time. A `snapshot` with no brief to supersede
  still clears a stale snapshot, as before, so it can remove one that another `snapshot --prior` of that brief wrote
  at the same moment.
  Every snapshot file is 0600, and a `.prior/` the command creates is 0700; one that exists keeps its mode.
  A `.prior` that is itself a link is refused: nothing is written or removed through it.
- `session-continue`, the first step of the fresh session, reads the newest brief in full, enters its worktree,
  reads the state fresh, and continues at its next steps. It keeps the brief's locked decisions, and checks each other
  claim a step builds on against the docs and code; where they disagree, the docs and code win.
  Started by a continuation, it searches nothing and reads the brief at the path the start context or first message
  says to read: on the background route the kept copy of the checked bytes. On the background route, what that message
  reserves for the Human still waits for the Human, whatever the brief asks.
  The next brief for the work carries the [chain](#the-chain) the start context names, or 0 after a typed resume.
  In a background continuation whose work ends with its final report and no new handoff, its last step runs
  `aidrian handoff end` by the plugin's own absolute path ([Ending the last hop](#ending-the-last-hop)).
