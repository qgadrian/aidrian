# Project setup

Read when a check verdict surprises you, when `aidrian pr auto-merge` says off, or before changing the `github` check lists.

`aidrian pr checks` takes its policy from the `github` group in the `config.json` of the checkout it runs in.
So run this skill from a checkout of the pull request's repository: `aidrian pr checks -R` refuses any repository that is
not a remote of the current checkout.
A host-qualified `-R`, such as `github.com/acme/notes`, must match the remote's host; an SSH alias remote or a local remote matches by path, and a bare `owner/repo` matches any host.
Each entry is part of a check name and matches any check whose name contains it, so pick parts that match only the checks meant.
An entry written with a leading `=`, such as `=🎭 E2E`, is the whole name instead: that is how an always-run aggregate
gate is required apart from the shards whose names it is a part of (docs/config.md § Naming a check).

- `requiredChecks`: put the end-to-end check family here (`["e2e"]`, say).
  Every matching check must exist and be `SUCCESS`: a skipped, neutral, or cancelled one fails, and a missing one keeps the
  run waiting. Without the entry, a skipped end-to-end check reads as a pass.
- `conditionalChecks`: the checks a path filter turns off when the diff does not touch their files.
  Once the list has an entry, any other `SKIPPED` or `NEUTRAL` check fails as an unexpected skip.
  A check belongs here only when the diff alone decides its skip. One that a label or another person's choice can skip
  does not, or that choice could turn a pull request green.
- `ignoreCancelledChecks`: checks whose `CANCELLED` is routine, such as a preview deploy an ignored build cancels.

When a run stops on an unexpected skip that looks routine, ask the user before adding it to `conditionalChecks`.
Never add an entry on your own during a merge run.

## An `unchecked` verdict

`github.checks` says whether the forge reports this repository's checks at all. `"expected"`, the default: a head with
no check row is a read with no answer, and `aidrian pr checks` exits 3. `"none"`: the repository runs its checks
somewhere else, such as a pre-push hook that runs the suite, so such a head is `unchecked`, exit 0 — nothing on the
forge holds it up, and nothing there proves it either.

Step 1 goes on at that verdict rather than stopping, since no forge check will ever arrive to wait for; the merge in
step 2 then needs one thing more than a `ready` verdict does:

- **The run that proves this head, named in this session.** Before step 2, the Human must have named the passing run of
  the project's own CI for `<sha>` — the pre-push hook's run of the suite, say — or you ask for it in one question and
  stop until it is answered. A merge request made before that run finished, or after it failed, is exactly what the
  forge cannot see here. Hard rule 1 still holds beside it: the Human's explicit request authorises the merge, and this
  says what the merge is standing on.
- **The verdict again after that answer, for the same `<sha>`.** Waiting for a person takes as long as it takes, and a
  check the forge does report, such as a deploy app's status, can arrive and fail in that time without the head or the
  base moving, which step 2's own reads do not weigh. So read the verdict once more before step 2, as one call with no
  wait and no deadline of step 1's — `aidrian pr checks <n> -R <owner>/<repo> --head <sha>` — since a reply that comes
  after step 1's deadline would otherwise end the run on a pull request whose head never moved. Go on only while that
  call exits 0; any other verdict ends the run where it stands.
- **The report never calls that head green, checked, or verified.** Quote the verdict line as printed, which says the
  forge reports no check, and name the run beside it.

A run through auto-merge, one where `aidrian pr auto-merge --check` exited 0, asks no one for the first bullet: the
gate stands in for it, since its `checks` condition counts the declaration only where the default branch and the base
both hold it, as read from the forge, and only beside a run of the default branch's `testing.fullSuite` that passed on
exactly `<sha>`'s files on this machine's record, and step 2 reads the gate again right before the merge. The second
bullet holds for every run, a Human attending it or not: read the verdict once more, as that bullet says, right
before step 2, and go on only while it exits 0, since the merge guard judges a deploy status that
arrived since step 1 only for a session no Human attends. The third holds as written: the report names that recorded
run as the evidence. `requiredChecks` must be empty beside the key, which is a config error when it is not. Only the declaration tells a repository with no checks from one
whose workflows are merely late to register, so never infer it from a wait. And no branch grants it to itself: the command reads
that key from the checkout it runs in, as it reads these lists, and counts it only where the branch the pull request
merges into declares it too, read from the forge (docs/config.md § No forge checks). A check the forge does report there, such as a deploy app's status, is judged by these lists as always
(docs/config.md § No forge checks).

## Auto-merge

`aidrian pr auto-merge --check` exits 0 only when all seven hold; with `--json`, `reason` names the first that fails,
and `others` the rest known so far, which may not be all:

- `team`: config.json `github.autoMerge.allow` is true on both the repository's default branch and the pull request's base.
  It reads them from GitHub as each branch commits them now, never from the checkout, so a branch cannot raise them.
- `checks`: the default branch names `github.requiredChecks`, or it and the base both declare `github.checks` `"none"`
  with a recorded run of the suite on exactly the head (§ An `unchecked` verdict), and this checkout's three check lists
  equal the default branch's, as sets, and its `github.checks` and `state.dir` too. A named check that has not registered is pending, not passed;
  `aidrian pr checks` reads this checkout, so equal lists make its verdict the default branch's policy.
  A config this checkout cannot read is off too.
- `paths`: gh lists every changed file with its change type, past `gh pr view`'s 100, or with a rename, through a comparison of the same two commits; a pull request of more than 300 files is off, since no read ties its whole list to the commits judged; a rename counts by its old path and its new one, and none instructs an AI session or decides CI: `AGENTS.md`, `CLAUDE.md`, `SKILL.md`,
  `CODEOWNERS`, `.aidrian.json`, or a file under `.claude/`, `.codex/`, `.aidrian/`, `.github/workflows/`, or `.github/actions/`.
  The plugin's own code that decides auto-merge also keeps it off, so the gate never approves a change to itself.
  The exception: with `github.autoMerge.includeGuardedPaths` true on both the default branch and the base, these pass,
  except the policy files, which stay off: `.aidrian/config.json` at any depth, `.aidrian.json`, `.aidrian.local.json`,
  and the `.aidrian` entry itself.
  With the key on or off, none is one of the files the gate reads its policy from, including a folder `.aidrian.json` names.
  Only `github.autoMerge.includePolicyFiles` true on both branches too lets those policy files through.
- `local`: this machine opted in, with `"github": { "autoMerge": { "enabled": true } }` in the main checkout's `.aidrian.local.json`,
  which git must not track, or, for an attended merge, one no unattended mark stands for, it has no setting and the
  default branch's `github.autoMerge.default` is `"on"`.
  For a merge from a session no Human attends, that default stands in for nothing and the switch must be set on: unset is off.
  On a merge from another project (below), the switch must be set on too.
- `author`: the pull request is the gh user's own.
- `outsider`: every comment and review on the pull request is by an owner, member, or collaborator, or by the `github.reviewer` bot.
- `review`: nobody's latest review requests changes, and this machine's review record holds a `received` review of exactly the current head, with nothing owed. A `none_needed` record of that head counts too only when its plan's reasons are exactly "only files that cannot change behaviour" at depth `none`, and every changed file is one `github.autoMerge.unreviewedPaths` lists on both the default branch and the base (empty by default, so off), one the default branch's `review.nonBehaviour` names and its `review.ignore` does not, is `.md` or a raster image, and is no guarded file even with `includeGuardedPaths` on, no path with a folder or name that starts with `.`, no host instruction name such as `GEMINI.md` or `AGENTS.override.md`, and no test file, fixture, or golden file. Each entry matches the whole path, and a `re:` entry is anchored. The team lists only files that no AI session reads as instructions and no build, docs site, or test reads as code or as an expected result, such as Markdown a docs site parses as MDX (Docusaurus) or as VitePress pages, a README run as doctests (cargo, pytest `--doctest-glob`), or an end-to-end test's expected files: the gate cannot tell. Any other pull request that needed no review waits for the Human.
- `trust`, only in a session no Human attends: the `github.reviewer` bot passed exactly the head on the forge, and the sign-off store holds the Human's sign-off on that head of every flow that asks for one (docs/review.md, Merge trust); with no bot set it stays off. In every session, it also stays off while the review record holds a settled bot answer for the head, one whose status card still records an earlier finding: the Human merges.

A project run's driver merging a pull request of another repository, a merge from another project, also needs that
repository's `github.autoMerge.fromProjects` to list the run's repository on both branches, and `team` says so when it does not.
`local` is then the run's main checkout's switch, which must be set on there: unset is off, so that repository's
`github.autoMerge.default` never opts this machine in. `review` reads the record in that repository's own state folder,
so its review runs from its own checkout first. No policy file and no judge's verdict merges this way, and in the
plugin's own repository neither does its release script or release workflow (docs/review.md, A merge from another project).

The team's `strategy` (null: step 0's order), `deleteBranch`, and `deleteWorktree` come from the default branch.
They decide an unattended run, and fill the choices the Human leaves out of a run the Human starts.
`deleteBranch` reads false while `keepBranch` says why the branch must stay.
`aidrian check` warns when the machine opts in and the team does not allow it.
Never change either setting during a merge run.
