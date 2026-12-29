# Re-check fixes

For each fix in `aidrian lesson stats` that has held for 14 days or more and has an `expect` line, run the command it names.
A fix with `amended <date>` lines under its `expect` line has corrections: the newest of them is the line that governs,
and the lines above it are what it used to say. Run that one's command and read that one's number; never run a command
or record a recurrence from a line a later correction replaced.
When the number did not move, record that as one more occurrence, with the numbers as evidence:

```bash
aidrian lesson add --same <id> <<'LESSON'
evidence: <the command and its output>
the fix did not move <the number>
LESSON
```

That reopens the lesson for the next batch. When the number moved, record nothing.

When the `expect` line itself is wrong, such as a residual it names that later work closed, or a command that no longer
reads the number, correct it instead of reopening or merging the lesson:

```bash
aidrian lesson update <id> --expect '<what should move now, and the command>'
```

That appends the correction with its own date and leaves the outcome, the link, and what the line said in place,
so the next re-check reads both. `--note '<text>'` corrects a note whose cause later work disproved.
Never merge a lesson to correct a sentence: `--outcome merged` is for a duplicate.
