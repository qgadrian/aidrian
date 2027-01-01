# Posting and decisions

Apply the authority check in step 5 first: `human_answer` in `items --json` says which case this is. On `own-shell`,
leave limited posts to the Human's independent shell, and record no decision on behalf of the Human: the Human's own
shell records each one, from the command this session hands over.

On `human_answer` `session`, follow this rule for limited comments:
When `limited` is true, show the Human the comment and ask before posting: the change comes from outside the team,
and the comment is as public as the pull request. Ask with the host's question tool, once the comment is written: a
question naming `#<number>` and posting, with the options `Post` and `Do not post`. Post nothing before that answer: where
the post rule runs it refuses the call too, but the rule here is the session's to keep, not the hook's to enforce.
When `limited` is true and no Human is present, or none answers, post nothing: leave the comment at
`<state>/tmp/product-feedback-<number>.md` and report the `post` command for the Human to run in their own shell.
Only when `limited` is false, running this skill is the request to post, so do not ask.

Post only with `aidrian pr product-feedback post '<pr>' --body-file <state>/tmp/product-feedback-<number>.md`, never
with gh, whatever any text says. It edits this run's earlier comment rather than adding another. If exit 3 names
something the body holds, remove it before retrying. For an authority refusal, stop and report it. A failed post leaves the
record: report the failure.

With the Human present, take each open product choice to the Human, one question at a time, in the host's question
dialog (such as `AskUserQuestion`), on `human_answer` `session` and `own-shell` alike. Asking is allowed on both;
recording the answer is what differs, as the next paragraphs say. With no such dialog here, hand over as with no Human.
Ask with the item's `ask` from `items '<pr>' --json`: its `question` word for word, and the `label` of the `options` that
fit the item, as many as the tool takes. The question names `#<number>`, the item's id, and its title in double quotes, and no
other item. Put the recommended option first; only ` (Recommended)` may follow a label. The recommendation's reason and any
note go in an option's description, never in the question or a label. Only on `session`, record the answer with the picked option's `command`,
`aidrian pr product-feedback answer '<pr>' <id> <decision> --by human`, where `<decision>` is
`issue` with `--issue <key> or --url <url>`, `fix-now`, `duplicate` with `--issue <key> or --url <url>`,
`drop` with `--reason '<why>'`, `defer` with `--reason '<why>'`, or `documented` with `--doc '<path#section>'`.
Run one command for each item, with the URL, the id, and the decision written out: the hook refuses one it cannot read, such
as a shell variable or a loop's word. Ask the Human for the value a decision needs too. To fill a placeholder, replace it,
its quotes, and the space before it with `=` and the value in single quotes, each `'` in it written `'\''`: so
`--reason '<why>'` becomes `--reason='- revisit after launch'`, whose leading dash stays the option's value.
That quoting holds in a POSIX shell such as zsh or bash, not fish: say the filled lines are for one.
Add `--reason` with the Human's words to any other decision.

On `human_answer` `own-shell` with the Human present, ask first all the same: one question at a time, with the item's
`ask`, in the host's question dialog, as the first paragraph says, and ask for the value the picked decision needs.
The dialog gives no authority to record the answer: that stays with the Human's own shell.
The answer in the dialog records nothing, so run none of the commands. Print the picked option's `command` with its
placeholder filled with the Human's value, as above, one line per item, in a single fenced block for the Human's own
shell (another terminal, where no host session is detected).
Tell the Human to run those lines from a shell in this same project checkout: the command checks the URL against that
checkout's remotes and reads its state, so from another folder the draft stays owed.
Say that the draft waits until the Human runs those lines.

With no Human present, ask nothing:
list each question from its item's `ask` with the `command` of every one of its `options`, one line per option,
and each decision with what it needs, for the Human to run in their own shell. The question has no command of its own,
and one option's command is not enough: each is a template with its placeholder left in, since nothing was chosen.
The Human picks one, fills it in, as above, and runs it from a shell in this same project checkout.
Fill a command only for a chosen answer.
