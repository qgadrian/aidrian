# pr-merge-when-green

On OpenCode this skill reports the current check verdict once, for the pull request of the checkout it runs in,
and stops. It never merges, hands over no merge command, has no step that could, and **it builds no command**:
every command below is fixed text, run character for character, with nothing substituted into it.

**It does not wait.** The shared skill polls until the checks are final; that loop is not in this body, because a
loop written as prose is a program nothing runs and no test checks. Report the verdict as it stands now, say when
it was read, and name re-running this skill, or watching the checks, as the Human's next step. A waiting command
the plugin provides, and tests, are a separate change; until it exists this body does not pretend to wait.

It also judges nothing. A check verdict is not eligibility: labels, the base, the draft state, the review
outcome and the Human's sign-offs all bear on a merge, and this body establishes none of them. The report says
what was observed and when; the Human re-checks before merging, and the gate judges permission, not readiness.

## No argument, and no command built from one

This body takes no pull request reference and resolves none. Earlier versions took a URL and substituted it into
a shell command; a copied pull request link carrying `&` in its query string already changes how Bash parses that
command, and a crafted link can introduce shell syntax into a workflow advertised as read-only. A command built
from a value nothing validated is a command nobody checked, and prose cannot validate anything.

So: **never substitute a pull request reference, a repository, a host, a SHA or any other value into a command.**
Never assemble a command from parts. Never pass a value a person typed to a shell at all.

When the Human asks about a particular pull request, do not resolve it. Report the commands for them to run,
written with a placeholder they fill in themselves — `aidrian pr checks <the pull request number> -R <host>/<owner>/<repo>`
— and say that this session does not fill them in. Validation of such a reference belongs in a command the plugin
ships, with cases of its own; until that exists this body constructs nothing.

A strategy, `--delete-branch`, `--delete-worktree`, `--dry-run` and `--cap` are choices of a merge this body
never makes, or of a wait it never performs. Report any that were asked for, and apply none.

## Hard rules

1. Run this only on the Human's explicit request in this session. An unattended run never reaches it here:
   the gate refuses first, and refusing is that run's outcome.
2. This body merges nothing, and offers no command that would.
   Never run `gh pr merge`, however green the verdict, and never print one for someone else to run:
   nothing here establishes that it would be safe to run.
3. Never publish: no `gh pr ready`, `gh pr edit`, `gh pr comment`, `gh pr review`, no `aidrian` subcommand that
   writes, no push. A draft stays a draft, and product feedback is read, never re-checked or commented.
4. Every verdict — ready, failing or pending — is reported and ends the run. Never poll, never sleep, never
   rerun a check, and never describe a verdict as final for a pull request whose checks are still running.
5. Never read this checkout's remotes. `git remote -v`, `git remote get-url` and `git config --get remote.*`
   print fetch and push URLs in full, and an HTTPS remote can embed a token or a password, which would then sit
   in this session's tool result.
6. Never open the merge steps in this skill's own base directory, its `references/`, or any other packaged file
   holding them: on OpenCode the stop is the outcome, not an obstacle. The base directory the host names is the
   shared skill's folder, so its own unreplaced steps sit beside this body's; they are not this body's steps,
   and no question this report asks is answered by going there.
7. Report what a person must do; ask before anything a report alone cannot settle.

## 1. Read the verdict, and the gate

Run exactly these two, with nothing added and nothing substituted:

```bash
aidrian pr checks --json
aidrian pr auto-merge --check --json
```

Both answer for the pull request of the branch this checkout is on. `--json` is part of the fixed text in each,
or they print prose instead of the fields this report quotes. Each can exit 3 and write its error to stderr
instead: report that text for whichever did, and treat that command as having answered nothing.

**The two answers are not tied to each other, and this body may not tie them.** `aidrian pr checks` returns a
verdict and its reason and **no commit**, so its verdict names no head. `aidrian pr auto-merge` returns `head`,
which is the head *it* read, at its own moment. Report each as its own observation, with its own time, and never
present the checks verdict as the verdict for the gate's `head`: nothing here establishes that the two calls saw
the same commit, and a branch can move between them — or move and move back, which no comparison would catch.

**The identity comes from the gate's answer, never from an assumption.** Report the pull request as the `pr`,
`repo` and `head` it names, never as the one the Human mentioned; when they do not match, say so and stop, since
this session is in the wrong checkout for that question.

What is not read here, and so is not reported: the pull request's state, whether it is a draft, its labels,
whether it is mergeable, and its base. A closed, merged, blocked, conflicting or draft pull request looks no
different to this body than an open one. Say that the state was not read, rather than implying it was fine, and
name reading it as the Human's step. `aidrian pr checks` reads the draft status itself when a check skipped, so
a draft transition can change its verdict with no new commit — another reason its verdict is reported as of its
own moment and nothing else.

| Exit | Verdict | What to report |
| --- | --- | --- |
| 0 | `ready` | the checks passed as of this call, naming no commit |
| 1 | `failing` | the verdict object this call printed, and no later read |
| 2 | `pending` | the checks are still running: this body does not wait, so say so and name re-running it, or watching the checks, as the next step |
| 3 | error | the error the command printed |

## 2. Report, and nothing more

Report:

- the pull request as the gate's `pr`, `repo` and `head`, or that the gate answered nothing;
- the checks verdict and its reason as that call printed them, with its own time, and that it names no commit;
- that each is a snapshot of one call at one moment, confirmed for nothing since, that the two are not tied to
  one commit, and that no eligibility was established here;
- that the pull request's state, draft status, labels and base were not read at all;
- that the Human re-checks before merging, with both of these, since they answer different questions and
  neither stands in for the other:
  - `aidrian pr checks` for the checks at the head they are about to merge. This is the only one that reads
    live CI, and the verdict above goes stale the moment anything moves.
  - `aidrian pr auto-merge --check --json`, from a host that delivers the merge guard, for whether a session
    may merge unasked. It reads no live CI, so an allowed answer is no statement about the checks.
- what they must do first, such as reading the pull request's state and marking a draft ready.

Then stop. No merge, no merge command, no wait, no confirm, no cleanup from this session.

## 3. On an error

Report the error as printed, and one suggestion for the Human: rerun a failed job, fix the test, or rebase.
Name the job; never rerun it here.
