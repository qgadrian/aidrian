# Lessons

The lesson inbox turns what goes wrong in sessions into fixes.
An agent captures a lesson with one command and goes back to its task.
A lesson from a Claude Code feedback draft takes its note from the draft text in the session: no command reads, edits, or deletes
the draft, so the `lesson` skill tells the Human it stays queued for the Human to send, if it is a Claude Code bug, or discard.
Later, a session opened for the `lesson-triage` skill routes each lesson to one end: a fix, an issue, a merge, or a rejection.
`lesson-triage --peek` prints the ranked inbox without loading knowledge or searching; `--limit N` sizes the batch.
A lesson that comes back after its fix reopens, so a fix that did not hold is visible.

## The inbox

The inbox is `lessons/inbox.jsonl` in the [state folder](project-folder.md#local-state): on this machine only,
shared by every worktree and clone of the repository. `aidrian lesson` is the only thing that reads or writes it.

### The plugin's inbox

A lesson with `target: plugin` is the plugin's to fix, so it goes to the plugin's inbox, not the project's:
the inbox of the plugin's own repository on this machine, `projects/<id>/lessons/inbox.jsonl` in the state root,
where `<id>` is the [project id](project-folder.md#local-state) of the `repository` that the plugin's `plugin.json` names.
A checkout of that repository has the same id, so its `aidrian lesson list` holds the plugin lessons of every project,
and the `lesson-triage` skill run there sees them all. Every row in it names the project it came from in `project`.

This holds for every way a lesson is written: `aidrian lesson add --target plugin`, `--same` and `--key` on a plugin lesson,
and the [automatic lessons](#automatic-lessons) whose target is `plugin`. The similar lessons that `add` names match against
the inbox the lesson lands in. `--same <id>` finds the lesson in the project's inbox first, then in the plugin's, and
records it there. `--key <key>` looks in the project's inbox first too, and in the plugin's only for a plugin lesson:
with `--target plugin`, or with no target when the lesson there that holds the key has `target: plugin`.
So a plugin key is one lesson across projects, and a project key never leaves the project's inbox.
A lesson whose target is unset or `project` stays in the project's own inbox.
The plugin's inbox is always in the state root: a `state.dir` in the plugin repository's config.json does not move it.

The file is only ever appended to. Each row is one event on one lesson, and the command replays them in order:

| `event` | Written by | What it does |
| --- | --- | --- |
| `add` | `aidrian lesson add` | Starts a lesson. A row whose `key` an earlier lesson holds is that lesson seen again instead. |
| `seen` | `aidrian lesson add --same <id>` | Records the lesson once more, with an optional note and evidence. |
| `update` | `aidrian lesson update` | Changes the tier, kind, or target, or records the lesson's triage. |
| `amend` | `aidrian lesson update --expect`, `--note` | Appends a correction to what the note or the expect line says. It replaces neither, and no outcome, link, or resolution. |
| `resolve` | `aidrian lesson resolve` | Closes the lesson with an outcome and a link. |
| `move` | `aidrian lesson update --target`, `aidrian lesson migrate` | Takes the lesson out of this inbox, after its rows were copied to another. |

A row is one append, so rows from concurrent sessions never interleave, and nothing rewrites the file.
A move reads the inbox, copies the lesson's rows, then writes its `move` row, so it holds the lock of both inboxes
from that read to its last row. Every writer that acts on what it read, `add`, `resolve`, `update`, and the automatic
signals, holds the lock of the inboxes it reads from that read to its append, so a row for a moving lesson lands before
the move reads it, and goes with it, or after, where its writer finds the lesson in its new inbox.
`update --target` takes the lock of the inbox the lesson moves to before it writes its `update` row, so a destination
it cannot lock leaves nothing written.
A command waits up to 5 seconds for a lock; then it fails with `is locked by another process`, naming the pid and the
lock file, and writes nothing. An automatic signal never waits, because hooks record it inside the host's hook timeout:
while another process holds the lock, it records nothing, and for a repeated block the next block tries again.

The lock is a numbered file beside the inbox, `inbox.jsonl.lock.<n>`, holding the holder's pid and host; the highest
number is the lock, and `inbox.jsonl.lock.<n>.released` marks it free. A process takes it by creating the next number,
which only one process can create, when the highest is released or abandoned. A lock held from this host is abandoned
only when its pid no longer runs: a live holder keeps it however long it runs. One held from another host, or naming no
pid, is abandoned after 10 minutes. No process deletes a lock it did not supersede, so two never hold it at once.
An inbox is locked, and compared with another, by its real path, so a `state.dir` that reaches an inbox through a
symlink is that inbox: one lock, and no move onto itself. Once the lock is idle, its last two files stay. A process that reuses the pid of a holder that died keeps that lock
held; when no aidrian command is running, delete the lock files.
A line that does not parse is skipped.
An `add` row with a `key` may also carry `once`, naming the event it reports: a later row with the same key and `once`
is that event observed again, and adds nothing.

## A lesson

| Field | Meaning |
| --- | --- |
| `id` | Eight hex digits. |
| `title` | The note's first line, cut to 120 characters. |
| `note`, `evidence` | What went wrong and what should have happened, verbatim; evidence is paths, links, or ids. |
| `tier` | `P1` blocks work or loses it, `P2` costs time or tokens, `P3` is polish. `P2` when not given. |
| `kind` | `bug` (something misbehaves), `gap` (nothing covers the case), `improvement` (it works, could cost less), or `rule` (a judgment to keep). |
| `target` | Who fixes it: `plugin` for this plugin's agents, skills, hooks, and commands; `project` for the project's knowledge, config, and code. |
| `key` | Optional. Rows with the same key are one lesson. [Automatic lessons](#automatic-lessons) always have one. |
| `source` | `manual`, or `auto` for an automatic lesson. |
| `session`, `agent`, `branch`, `worktree` | Where it was captured; `session` is Claude Code's session id, as on [dispatch log](dispatch-log.md) rows. |
| `project` | In the plugin's inbox, the project id it came from, such as `notes-1a2b3c4d`. `list` shows it as `from <project>`. |
| `seen`, `occurrences` | How many times it happened, and the later times with their notes. `--json` shows the last five. |
| `status`, `outcome`, `link`, `expect` | `open` or `resolved`; how it ended, where to, and for a fix, what number should move. |
| `reopened`, `resolutions` | How many times a fix did not hold, and every resolution with the occurrences that came after it, each with the `project` whose session recorded it. |
| `amendments` | The corrections to the note or the expect line, oldest first, each with its own `at`, its `project`, the one whose session wrote it, and `after`, the index in `resolutions` of the lesson's latest fix when the rows were replayed, or `null` for a correction to the note of a lesson with no fix. The note and the expect line keep what they said, so a reader sees both. `list` marks such a lesson `amended`. |
| `merged`, `mergedInto` | The lessons merged into this one, or the one this one was merged into. |
| `triage` | What triage found, from `update --triage -`: `existing`, `proposed_end`, `owner`, `expect`, `verdict`, `reason`, and the `at`, `project`, and `target` the command stamps. `--json` shows it for 14 days, and only in the project that wrote it; `null` otherwise. A resolution, a new target, a corrected note, or an occurrence after its `at` clears it, including a lesson merged in, or its occurrences, from after that time. |

## Commands

```console
$ aidrian lesson add --tier P1 --kind bug --target plugin <<'LESSON'
evidence: logs/push.txt
git push exited 141 after the pre-push hook passed, and the remote did not move
The ssh connection idled out while the hook ran for ten minutes.
LESSON
5ad59dae
```

Everything after the options travels on stdin through a quoted heredoc, so nothing in it is expanded.
Leading `evidence:` lines are evidence, and a leading `title:` line is the title, for a note whose first line is not one;
the note is the rest.

- `add` prints the lesson's id. When other lessons look like the same problem, it names up to three and the command that
  merges the new one into one of them. It compares words, weighting the ones that are rare in the inbox.
- `add --same <id>` records a known lesson again. `--key <key>` does the same for any row with that key, so a script can
  report one problem many times and keep one lesson. A key no lesson holds yet starts one where `--target` sends it.
- `list` shows the project's open lessons in triage order: tier, then age. `--status resolved|all`, `--tier`, `--kind`,
  `--source`, and `--limit N` narrow it; `--target project` too, and `--target plugin` reads the plugin's inbox instead.
  `list <id>` shows one lesson in full. `--json` adds `similar`, the ids of up to three lessons that look like the same problem.
  A lesson read from the plugin's inbox shows `from <project>`, the project it came from.
- `resolve <id> --outcome <outcome> --link <ref>` closes a lesson; `--link -` reads the link from stdin.
  `--expect '<what should move, and the command that reads it>'` records how to check a fix later.
- `update <id> --tier P1` changes the tier, kind, or target, such as when triage disagrees with the capture.
  A new target moves the lesson, whole: `plugin` to the plugin's inbox, and `project` out of it, back to the inbox of the
  project it came from. Run that one from the project's checkout, or with `--project <dir>`: from anywhere else, the lesson
  goes to that project's folder in the state root, which a `state.dir` in its config.json moves away from.
  A new tier or kind alone moves nothing.
- `update <id> --expect '<text>'` and `update <id> --note '<text>'` amend what the record says: the correction is
  appended with its own date, and the note and the expect line keep every word they had.
  `--note` corrects a note whatever the lesson's status. `--expect` corrects the expect line of the lesson's latest fix,
  the `mechanism` or `rule` resolution a re-check reads, so it needs one: on a lesson with none, never resolved or ended
  in an issue or a rejection, it fails, naming `--note` and `resolve --expect` instead. An issue or a rejection recorded
  after a fix takes no correction and changes no fix's number.
  `--expect -` or `--note -` reads the text from stdin, for a correction with newlines in it; only one of the two
  may. They take no `--tier`, `--kind`, `--target`, or `--triage`, and they write no outcome, link, or resolution row,
  so a resolved lesson's outcome can never be replaced by an amendment.
  `list <id>` prints a correction to the expect line inside the fix it corrects, and one to the note alone under the
  note, each as `amended <date>`; the answer an amending `update` prints names which fix of how many instead, since it
  shows no fix to sit under. `stats` prints the corrections to a fix's expect line under that line, and the newest of
  them is the line that governs a re-check.
  Every line that holds an expect line, a fix's own and a correction alike, shows `from <project>` when the session that
  wrote it belonged to another project than the lesson came from. A line with no such name was written for the project
  whose inbox holds the lesson: the project of the checkout the command runs in, or, for a lesson in the plugin's inbox,
  the project `list <id>` prints as `project:`, which is the plugin's own repository for a lesson that names none.
  A corrected note names another cause, so it clears the lesson's `triage` record; a corrected expect line is about the
  fix and keeps it. See [Correcting the record](#correcting-the-record) for which command to reach for.
- `update <id> --triage -` keeps what triage found on the lesson, so a later triage reuses it instead of searching again.
  It reads one JSON object on stdin with these keys. Three are required: `existing` (the docs, issues, or pull requests
  that already cover it, or for a rule the doc it goes into), `proposed_end` (`Fix now`, `Issue`, `Merge`, or `Reject`), and `owner`. `expect`, `verdict`
  (`declined`, `failed`, or `null`), and `reason` are `null` when left out. The command adds `at`, `project`, and the lesson's
  current `target`, over any the record carries, so a record resent from `list --json` passes; any other key fails.
  It takes no `--tier`, `--kind`, or `--target`, and each write replaces the record whole.
  `list --json` and `update --json` show the record for 14 days after its `at`, and only in the project
  that wrote it; otherwise `triage` is `null`, and triage reads the lesson afresh.
- `stats` counts what is open, what moved in the last `--since 30d`, and whether each fix since then held.
- `nudge` prints the session-start line.
- `migrate` moves every plugin lesson that an earlier version left in a project's inbox to the plugin's inbox:
  from each project folder in the state root, and from this project's inbox wherever `state.dir` puts it.
  It keeps each lesson's id, occurrences, evidence, status, and the lessons merged into it, and writes `project` on the copies.
  It never touches a lesson whose target is `project` or unset. A second run moves nothing; `--dry-run` only prints the list.
  A run cut short and run again copies no row twice, and finishes each lesson it had started copying, whole.
  A moved lesson whose key a lesson in the plugin's inbox already holds joins that lesson, and the output says so:
  only its occurrences move, its `add` and `seen` rows and those of the lessons merged into it, and its ids find the holder.
  Its own updates, amendments, and resolutions are dropped from the record: nothing lists them after the move, and the holder keeps
  its tier, kind, target, amendments, and status. An occurrence dated after the holder's fix reopens it, as any occurrence does.
  Run `migrate --dry-run` first to read which lessons join which. A joining lesson's resolution never moves,
  even one written just before the move: when it matters, record it on the holder after the move with `aidrian lesson resolve`.
  Upgrade the plugin on every host of the machine before you run it: an older copy reads no `move` row, so it still lists the
  moved lessons in the project's inbox, and it files new plugin lessons there; run `migrate` again after one did.

`resolve`, `update`, `list <id>`, and `add --same` look an id up in the project's inbox, then in the plugin's.
Every command takes `--project <dir>`, so one checkout can read another project's inbox.

## Outcomes

| Outcome | When | `--link` | A later occurrence |
| --- | --- | --- | --- |
| `mechanism` | A script, check, or hook now catches it | the commit or pull request | reopens it |
| `rule` | Judgment no mechanism can encode, now written in the doc that owns the topic | the doc or pull request | reopens it |
| `issue` | Work bigger than one change, now in the tracker | the issue | counts, and stays resolved: the tracker owns it |
| `merged` | Another lesson is the same problem | that lesson's id | goes to that lesson |
| `rejected` | Specific to one session, already fixed, or not worth its cost | the reason | reopens it |

Merging moves the lesson's occurrences to the lesson it names, and any later row for its id or key goes there too.
An occurrence counts against a resolution only when it happened after it, so merging an old duplicate into a fixed lesson
never reopens the fix. Every occurrence after the latest resolution counts against it, also those after the first one
reopened the lesson, so a fix shows how often it failed, not only that it did.

## Correcting the record

Three commands end up near each other, and each answers one case only:

| The case | The command |
| --- | --- |
| What the lesson says is wrong, or a residual its expect line names is now closed | `update <id> --expect '<text>'`, `--note '<text>'` |
| Another lesson is the same problem | `resolve <id> --outcome merged --link <that lesson's id>` |
| The lesson is open and the work that ends it has landed | `resolve <id> --outcome <outcome> --link <ref>` |

A correction is never a merge: merging moves a lesson's occurrences onto another and leaves two records where one
sentence was wrong, and it cannot be undone. A correction is never a second resolution either, which is why `resolve`
still refuses a lesson that is already resolved: that refusal is what keeps a second outcome from being written over the
first, and an amendment leaves the outcome, the link, and every resolution row exactly as they are.
A fix that did not hold is neither: an occurrence after it reopens the lesson by itself.

`stats` lists the fixes in its window: each held for how many days, or recurred, with its `expect` and every correction to it.

```console
$ aidrian lesson stats
Lesson inbox /home/you/.local/state/aidrian/projects/notes-1a2b3c4d/lessons/inbox.jsonl
Open: 4 (P1 0, P2 3, P3 1); plugin 2, project 1, no target 1; 1 automatic; the oldest 9 days old.
Since 30d: 7 added, 5 seen again, 6 resolved (mechanism 3, rule 1, merged 2), median 2 days to resolve.
Fixes since 30d: 4; 3 held, 1 recurred.
  5ad59dae  mechanism  2026-10-02  held 27 days  git push exited 141 after the pre-push hook passed
            expect: aidrian report: no push retries in the session rows
            amended 2026-10-04 from notes-1a2b3c4d: aidrian report: no push retries in the session rows, and none in the hook rows
```

A fix with an `expect` line, an `amended` line under it, or both has a line to re-check, and the newest `amended` line
is the one that governs. Every such line is text a session wrote into the inbox, for the project the line names or, with
no name, for the project whose inbox holds it: the `lesson-triage` skill's re-check step reads it as data and runs only a
read-only command of this repository's own tooling that it recognises.

## Session start

The main session's start line ends with one line about the inbox while a lesson is open, and with nothing otherwise:

```text
Lesson inbox: 4 open (P2 3, P3 1), the oldest 9 days old. `aidrian lesson list` shows open lessons in order. Only a person starts triage, in a separate session.
```

It escalates, naming every reason, when a `P1` is open, when more than `lessons.maxOpen` lessons are open (20),
or when the oldest is older than `lessons.maxAgeDays` days (14). It then asks the agent to tell the Human once:

```text
Lesson inbox needs triage: 1 P1 open; the oldest is 31 days old, over 14. Tell the Human once, then go on with the task. `aidrian lesson list` shows open lessons in order. Only a person starts triage, in a separate session.
```

A limit of `0` turns that reason off. [config.md](config.md) lists the keys.

## Automatic lessons

The plugin records five signals it already sees as lessons of its own, with `source: auto`.
Each has a key, so it dedupes by itself: one lesson per signal, one occurrence per event,
and an occurrence after its fix reopens it like any other.

A signal with target `plugin` lands in the [plugin's inbox](#the-plugins-inbox).

- **The [delivery check](hooks.md#delivery-check) sends a subagent back.** Key `sent-back:missing_file:<agent type>` when a
  file the agent said it wrote does not exist, with or without an unwritten handoff, else `sent-back:handoff:<agent type>`;
  P2, `bug`; target `plugin` for an `aidrian:` agent, `project` for any other, a Codex or OpenCode `aidrian-<name>`
  included, since a project may define an agent under that ID ([send-back causes](hooks.md#send-back-causes)).
  It stays quiet: it fires only when a file the agent said it wrote does not exist, or a handoff file its brief named
  is still unwritten, with no report to write there or a write that failed, once per stop. Its note names which of the two it was.
  Each [send-back cause](hooks.md#send-back-causes) has its own key, so a fix for one is never judged by another.
  An inbox that holds a lesson under the old key `delivery-check:<agent type>`, and none under the cause's own key,
  keeps receiving the occurrence there, open or resolved, so that lesson is seen again or reopened as before.
- **A subagent ends its turn with a background task it started still running**, after the [background check](hooks.md#background-check)
  already sent it back 5 times in a row to wait. Key `idle-with-children:<agent type>`, the `background` cause's key; P2, `gap`; target `plugin`.
  It stays quiet: a send-back is the check working; only the stop the cap lets end, with the task still running, counts.
- **One of the plugin's [blocking rules](hooks.md#recorded-blocks) blocks one agent run 3 times for the same cause.** Key `hook-deny:<rule>`; P2, `gap`;
  target `project` for `agent-gates` and `tracker-guard`, whose gates and `tracker` key the project writes, `plugin` for any other.
  It stays quiet: one block is the rule doing its job; three for the same cause in one run is an agent fighting it.
  A run is one subagent, by its `agent_id`, or the main thread; the cause is the rule's own words for what it matched,
  the `reason` of its `hook_deny` row. A count per session once filed lessons for blocks days apart, by different agents,
  on different pull requests, for different causes, each a block the rule was right to make.
  A refusal because the guards or the project run rule ran out of their [time budget](hooks.md#agent-gates), the causes
  `past the guards' time budget` and `the project run rule ran out of time`, never counts: it is the machine's load, not a
  way the agent was never shown, and its message already gives the retry steps.
  Nor does a block for a payload whose `transcript_path` names a file that does not exist: no host wrote that session,
  as when a script pipes one made-up payload into a hook again and again to measure it.
  The tracker write guard's [refusal of a write with no read yet](config.md#how-a-write-is-judged) counts once at most, at the session's end,
  and only when no read was recorded, so a batch of first writes never fires this, and a session stuck on that refusal files no lesson by itself.
  With `telemetry.enabled` or `telemetry.hookDenies` off, such a session leaves no row either, though the agent still sees each refusal.
- **`aidrian pr await-review --request` or `aidrian pr review` stops at the round limit while the last round still had open work**,
  config.json `github.maxReviewRounds`. Key `review-rounds`; P2, `project`.
  Open work is an open or uncounted finding, a failing check, a removed test, a flow whose invariants are not all held,
  or a review bot answer that was not clean; an approving bot review with no inline comment is clean.
  A last round that came back clean records nothing, though the command still stops with `round_limit` and exit 4.
  After a push, `aidrian pr review` reads the current head's cap evidence, such as a deleted flow test or an attest on
  that head, not only the last reviewed round's. A carried bot cap there has lost the bot's clean answer, so a plan that
  hits its own cap before asking the bot files the lesson even for a round the bot answered clean; a cause rebuilt for
  a round an older plugin kept none for holds no flow evidence, so a violated invariant there is not counted.
  It stays quiet: it fires once per pull request and round count, and a re-run at the same count adds nothing.
- **A tool runs on a server the [tracker](config.md#tracker) lists name, and neither list names the tool.**
  Key `tracker-unlisted:<tool>`; P2, `gap`; target `project`.
  It stays quiet: a tool whose name says it only reads is left out, a session writes one row per tool,
  and a tool is one occurrence for good, so a lesson rejected because the tool only reads never reopens.

A row holds names, counts, paths, and ids, never a prompt, a command, or tool output; the `session` id finds the rest.
The block counts live in the hooks' counts folder, `<state root>/hook-counts`, never the temporary folder, which a
confined session's sandbox may write: a FIFO planted at a count would hold the blocking hook past its time, and the host
would then run the call it refused. One folder per session holds a small file per rule, agent run, and cause, which grows a byte per block,
so subagents that block at the same time all count; each is opened without following a link or waiting, and counts
only as a regular file of the user with one link. The session-end hook deletes the session's folder, and sweeps up to
2,000 entries of the counts folder older than 7 days, as a session that never ended leaves them.
That folder also holds a marker per tool noted, so a session notes each tool once.

Not recorded: the session-length reminder fires in most long sessions by design, and its numbers are already in the dispatch log.
Another producer, such as a script that reads `aidrian report`, can add its own signal with `aidrian lesson add --key <key>`.
The `harness-health` skill does that for the problems of [`aidrian report health`](dispatch-log.md#health) that the Human accepts:
a sent-back agent, a blocking rule, and review rounds take the keys above, so each is the same lesson seen again;
a sent-back problem takes the key of its [send-back cause](hooks.md#send-back-causes), or the old `delivery-check:<agent type>`
when a lesson holds that and none holds the cause's own, so it joins that lesson,
and the other problems take `health:<kind>`, followed by `:<agent or doc>` when the problem has one.
A problem whose key belongs to a resolved lesson is captured only when the rows dated after that resolution show it again,
so the failures that led to a fix never reopen it.
`"lessons": { "auto": false }` in config.json turns all of them off.

## Rows from the first version

Rows written before events existed still read: the first row of an id adds the lesson, and a row with
`"status": "resolved"` resolves it, whether it is that same row or a later one.
Their `kind` of `harness`, `product`, or `process` is dropped, and their outcomes `duplicate` and `dropped` read as
`merged` and `rejected`.
