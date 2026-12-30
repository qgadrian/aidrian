# 0002. Declare none of the transcript fields on OpenCode

- Date: 2026-12-29
- Deciders: Adrian, on a `decide` quorum's ruling, which the losing side conceded

## Status

Accepted.

## Context

A hook script on OpenCode is a child process of the background service with that service's own environment and no
plugin context, and from there it can read the live session: `GET /api/session/{id}/message`, authorized by the
password the service records in `service.json`. [The running service's message
route](../providers/opencode.md#the-running-services-message-route) records what that read reaches and on which host
version each reading was taken.

That route raised a question the page carried as an open one: should the bridge **derive** a per-session JSON Lines
file from it — session and event ids, timestamps and provenance, no prompt text — put that file's folder in
`transcriptFolders` and pass the file as `transcript_path`, or should the adapter go on declaring none of the
transcript fields? Declaring them is what turns on the Stop hook's transcript-dependent checks, which are off on this
host, so the question is what a session may be judged attended on.

`aidrian decisions resolve` returned `authority: ask` for it, as a security-class decision, and Adrian's standing
instruction sends one of that weight to a quorum. The quorum ran in `decide` mode, over ten cross points, and position
B — derive the file — conceded.

## Decision

**The OpenCode adapter supplies none of the transcript fields and names no folder in `transcriptFolders`, and the
bridge derives no transcript file and passes no `transcript_path`.** `plugins/aidrian/lib/hosts/opencode.mjs` declares
`transcripts: false` and no `ownTranscript`, `humanPrompt`, `entryTime` or `trustedTranscript`; that is the settled
state, not a gap waiting on work.

**What decided it is `promptReader` in `plugins/aidrian/lib/hosts/index.mjs`:**

```js
if (typeof host?.humanPrompt !== 'function' || typeof host.ownTranscript !== 'function') return null;
```

The reader such a file would be for answers `null` unless the adapter supplies **both** `humanPrompt` and
`ownTranscript`. A file named in `transcriptFolders` and passed as `transcript_path` declares neither, so it reaches
that reader not at all; and declaring the pair means declaring `ownTranscript`, which the same module defines as a
transcript "kept where the session cannot write". No file the plugin itself writes can carry that promise on a service
that confines nothing — one credential reads every session the machine's OpenCode holds.

Three further grounds stood unanswered across the whole quorum:

- The adapter names **no** transcript folder at all, so such a declaration adds a surface rather than continuing one.
- `transcriptFolders` is defined for the folders under the account's home folder where a host keeps its own
  transcripts, and `lib/unattended-write.mjs` enumerates them from the account home and the environment alone. A folder
  under the plugin's state folder is not one of those, the more so since `config.json`'s `state.dir` can put that
  folder inside the repository.
- A dispatched prompt arrives as a `user` entry. Reading such an entry as attendance would mark an agent-dispatched
  session **attended**, which on a security-class decision is the direction that matters.

## Alternatives

- **Derive a per-session file under the plugin's state folder and name it in `transcriptFolders`.** Rejected on the
  reader above, and conceded: the attendance reader needs both fields, the message route gives a typed prompt, an
  application's prompt through the API and a dispatch one shape, and even with [session
  guards](../providers/opencode.md#optional-session-guards) on, independent shells and later plugins stay outside the
  guarantee `ownTranscript` makes. A metadata-only file writes less to disk and resolves neither requirement.
- **Declare the fields over the route directly, with no file at all.** Rejected for the same reason in its plainest
  form: `humanPrompt` over this route would be wrong in the direction that marks an unattended session attended.
- **Leave the question open.** Rejected: it is not a missing measurement. The two this question waited on are both
  taken — whether a turn's last row is stored when the idle fires, and whether anything on an entry separates a typed
  prompt from a dispatched one — and what remains is the vouch, which no measurement answers. What is still unread,
  whether a whole history can be paged and at what cost, is an input the transcript **fields** wait on and not one
  this question waited on. An open frame invites every later slice to re-reason a security question on its own.

**Two arguments for this decision that do not hold, written as the claims they are so nothing reuses them:**

- **That the working agreement's reader rule forbids a derived record.** It does not. "Never passes off an empty
  value, a default, or the next layer's" governs a reader whose read **failed**, and a record built from successful
  reads is none of those three.
- **That naming a folder in `transcriptFolders` would be a mere label while OpenCode's own guards are off.** It would
  not. `transcriptFolders` in `lib/hosts/index.mjs` collects folders from every adapter, and the other hosts' hooks
  run the write guard over all of them, so a folder named here would be refused to an unattended session on those
  hosts. That part is live and verified, and a later host author adding a folder should rely on it; what fails is
  using it as a reason for **this** decision, which rests on the reader and the vouch instead.

## Consequences

- The Stop hook's transcript-dependent checks stay off on OpenCode, and a report carries the [continuation
  object](../hooks.md#the-continuation-object)'s record of the obligations a session was already told about instead.
  `typedSince` answers "cannot tell" here, which is the honest answer and not a degraded one.
- **A check that read a transcript field need not stay off; it needs its own input.** The child stop's handoff delivery
  was one: it wrote only where `agent_transcript_path` was set, so this decision left it off on OpenCode, and a
  dispatcher there got no handoff file at all. It now rests on an input of the host's own, `settled` on the
  `handoff_request` the bridge sends, which vouches for the dispatch and for a finished turn and authorizes the delivery
  write alone ([the delivery check](../hooks.md#delivery-check)). That is the shape this record points the session-row
  residual below at, and no transcript field is declared for either. What stays off is every check that reads a
  transcript to judge **attendance**, which is what this decision is about.
- **One residual, named rather than closed.** `plugins/aidrian/scripts/hook-session-end.mjs` gates the telemetry worker
  on `input.transcript_path` and the project's telemetry switch alone, with no adapter transcript field in the path. A
  derived record carrying usage would therefore have reached the session row for a deleted session: that is one real
  consumer this decision leaves unserved, not a blocked one. Session rows stay unwritten on this host, and anything
  that wants them needs its own input, not a transcript field.
- **What would reopen it**, and only together: something other than the entry type that separates a typed prompt from a
  dispatched one, and a location the host confines, so that `ownTranscript`'s vouching-by-location translates. The
  `agents` field on a `user` row is **not** that separator — it is the composer's envelope, documented nowhere as
  attendance, and any caller passing `agents: []` mints a false positive. The readings behind both halves are in [the
  message route's section](../providers/opencode.md#the-running-services-message-route).
- Any later host whose sessions live in a service rather than in files meets the same question, and this record is the
  answer to copy: the fields describe a transcript a host keeps, not one a plugin can assemble.
