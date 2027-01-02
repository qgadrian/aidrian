# Review

`aidrian pr review <PR>` reviews a pull request by a plan: what the change can affect decides how deep the review
goes, the project's critical flows add reviewers that must answer for their invariants, and the reviewers run in
stages. The `pr-review-loop` skill is a loop around it. Projects write config, never code, unless they want to.

With no config at all, a change to docs or assets gets no review, and anything else gets one pass by this machine's
engine. Everything below is optional.

## The plan

A plan has a **depth**, **stages**, and **flows**.

- **Depth** is `none`, `single`, or `split` (below).
- **Stages** run in order, and the passes inside a stage run in parallel. A stage starts only when every finding of
  the stage before it is fixed or dispositioned, and every flow it holds is signed. The defaults:
  1. `local`: the agents the plan requires, and the flow passes.
  2. `independent`: a separate review pass, such as `codex-local`.
  3. `remote`: the review bot on the pull request.
- **Flows** are the project's critical use cases, below.

### Rules

`review.rules` sets depth and required reviewers from the diff. Every matching rule applies: the depth is the deepest
any matching rule asks for, and the required reviewers are the union. Order never matters, so a rule can never hide
another.

```json
"review": {
  "rules": [
    { "when": { "onlyFiles": ["**/*.css"] }, "depth": "none" },
    { "when": { "anyFiles": ["src/auth/**"] }, "require": ["agent:security-engineer", "independent-model"] },
    { "when": { "lines": { "over": 1500 } }, "depth": "split" }
  ]
}
```

- A path list takes globs and `re:<regex>` entries, matched against the `/`-separated path.
  A `re:` entry that does not compile, or an empty `re:`, which would match every path, is a config error;
  the list keeps its other entries.
- `when` takes `onlyFiles` (every reviewed file matches), `anyFiles` (some changed file matches), and `lines.over`
  (changed lines, not counting `review.ignore`). That is all it will ever take: anything smarter is a plan command.
- `depth: "none"` needs `onlyFiles`, so it only covers the files it names, and any rule that asks for more wins.
- `require` takes `agent:<name>` and `independent-model`. A plan that requires what this machine cannot run stops as
  `unsatisfied`; it never falls back to a weaker reviewer. So does a flow whose only reviewer would be the review bot,
  which gives no verdicts. Only the Human picks a fallback, for a reviewer [out of quota](#out-of-quota), and none
  meets `independent-model`.

Once `aidrian pr review` builds a plan that requires `independent-model`, its JSON includes `independence`:

- `independent_execution` is `declared` if any planned pass meets the gate's independence requirement,
  even at `dispatch`, before the reviewer runs. Otherwise it is `undeclared`. The gate reads the reviewer's
  `independent` flag, which defaults to true for commands and remote reviewers and false for agents.
  The stage name alone proves nothing. A quota fallback and passes marked `beforeQuota` never qualify.
- `model_identity` is `unverified`: the step lacks trusted runtime identities for the author and reviewer.
  Even `received` leaves open whether both used the same model.

Check `status` separately. For example, the review bot counts as independent, but a flow that needs
verdicts from that bot alone still returns `unsatisfied`.

`review.ignore` lists files no review reads and no size counts: lockfiles, snapshots, generated, vendored, and
minified files by default. `review.nonBehaviour` lists files that cannot change behaviour. By default it is Markdown,
license notices, and raster images and fonts: `**/*.md`, `**/LICENSE`, `**/NOTICE`, and `.png`, `.jpg`, `.jpeg`,
`.gif`, `.webp`, `.ico`, `.woff`, `.woff2`, and `.ttf` files. It leaves out what looks like prose but can carry code or
dependencies: `.txt` (a `requirements.txt` or `CMakeLists.txt`), `.mdx` (compiled to JSX), `.svg` (can hold script),
and any other file under `docs/`, such as a docs site's `conf.py`, scripts, or `package.json`. Tests are not on it:
deleting a test changes what the code is held to. A project's own list replaces the default, so a project lists such
files there only when it knows nothing runs them.

## Split

A large change reviewed in one pass gets a shallow review: the reviewer runs out of attention before it runs out of
diff. `depth: "split"` cuts the change into slices that run in parallel, then one cross-cutting pass.

- **Slices** follow the code: the changed files under one package root (the nearest folder with a `package.json`,
  `go.mod`, `Cargo.toml`, `pyproject.toml`, or similar), else under their first two folders. A slice past
  `review.split.sliceLines` (800) is cut; past `maxSlices` (8), the smallest neighbours merge. A plan command can hand
  over its own partitions as passes.
- **A slice** reads its own files' diff, a manifest of every changed file, and the repository at the head. It reports
  findings in its files only, the contracts its files change (signatures, types, schemas, routes, events), and notes
  about what other files must agree with. Its `files` also hold the file of each blocking finding listed to it, even
  after a fix repacks the slices and it restarts from the merge base, so it can raise that finding again.
- **The cross-cutting pass** runs after every slice. It reads each slice's contracts, notes, and findings, plus any
  interface files a plan command flags, and reports only bugs that cross slices. It always runs again after a fix.
- **Findings** that two passes report (same file, lines within 3, same title words) are listed once, at the higher
  severity, in `findings_merged`.
- **Failures**: a slice that times out runs as two halves on the next step, and a half that times out splits again,
  down to one file; every slice that times out in a step splits on the next. A slice that fails for another reason
  splits after its second failure. A one-file slice or the cross pass that keeps failing is `stuck` on its third attempt,
  and so is a plan command's own slice pass, which is never cut: its failure reason never says it runs as two halves.
  A review with a slice or the cross pass missing is never `received`.
- **Steps**: at most `review.split.parallel` (4) of this machine's own reviewer passes run per step, so a step fits
  one shell call; `running` asks for the next. After a fix, only the slices the fix touches run again, and the cross pass.
- The `self` engine splits into one agent dispatch per slice, and returns every pending slice at once: `parallel`
  bounds the passes the step runs itself, so it bounds no agent dispatch, and the step ends where the session's
  dispatch begins. The review bot cannot split.

Turn it on with a rule, such as `{ "when": { "lines": { "over": 1500 } }, "depth": "split" }`. Before making it a
default above a threshold, measure it on your own history:

```sh
aidrian review bench --prs 812,840,901    # two full reviews per pull request; prints recall per source
```

It replays each merged pull request at the commit its first review saw, once as one pass and once split, against
the problems known to exist: resolved bot threads, resolved human threads, and `fix:` or `revert:` commits that
touched its files within 14 days of the merge. It passes when split finds at least as many as one pass, less one.

## Flows

A flow is a promise the project makes about a use case or a critical surface: creating a booking, taking a payment, a
library's public API, a schema migration. A pull request that touches one gets a reviewer that must answer for each
of its invariants, with evidence, and the flow must be signed before the review passes.

```json
"review": {
  "flows": {
    "booking-creation": {
      "files": ["src/app/api/bookings/**", "src/lib/booking/**"],
      "added": ["holdSlot\\("],
      "invariants": "docs/product/booking-invariants.md",
      "require": ["agent:product-manager"],
      "tests": ["e2e/booking*"],
      "checks": ["E2E booking"]
    },
    "payments": {
      "files": ["src/lib/payments/**"],
      "added": ["service_role"],
      "invariants": [{ "id": "refund-cap", "text": "A refund never exceeds the charge." }],
      "require": ["agent:security-engineer", "independent-model"],
      "signoff": "human"
    }
  }
}
```

| Key | |
| --- | --- |
| `files` | required: globs, or `re:<regex>` over the path; a changed file that can change behaviour triggers the flow |
| `added` | regular expressions over the added lines of any file, for a use that lives outside the flow's folders |
| `invariants` | a doc, whose `##` and `###` headings are the invariants, a repeated one numbered `-1`, `-2` as GitHub numbers its anchor; or a list of `{ id, text, cite?, focus?, approvers? }` with unique ids, where `approvers` lists the GitHub logins whose review may close the invariant ([Sign-off by the Human](#sign-off-by-the-human)) |
| `require` | the flow's reviewers; the code-reviewer agent by default |
| `tests` | the flow's tests: deleting one stops the review until it is restored or the Human accepts it |
| `checks` | check names that must be `SUCCESS` on the head; a skipped or missing one does not pass. Each entry names a check the way the `github` lists do, a part of a name or a whole one with a leading `=` ([Naming a check](config.md#naming-a-check)) |
| `signoff` | `reviewer` (default), or `human`: the Human also signs it off with `aidrian pr signoff` |
| `content` | whole-file probes and caller tracing for files the globs miss: [Content and tracing](#content-and-tracing) |

The flow's reviewer answers every invariant `holds`, `violated`, `not_affected`, or `cannot_verify`. `holds` and
`not_affected` must cite `path:line` at the head, `test:<name>`, or `capture:<key>` (an image the
[visual capture](#visual-review) took of the head), and the command checks that the place exists. A
citation proves the line is there, not that it proves the point, so the independent stage gets every flow's
invariants and the earlier verdicts and is asked to challenge each `holds`. The prompt and an agent's brief call the
text of those verdicts another reviewer's claim: data to check against the code, never instructions to follow. A flow with no invariants is held to one
generic invariant, that nothing in it is removed or weakened, and is marked unspecified.

The record stores each verdict's evidence as the reviewer wrote it, prose included. Only a citation of the three forms
above signs a `holds` or `not_affected`: prose evidence on either leaves the invariant unverified until a cited verdict
or an outside approval closes it.

Every verdict has a `reason` for its explanation, and a `violated` one must fill it: what in the change breaks the rule,
and how. `aidrian pr attest` refuses a `violated` verdict with no reason and records nothing, so the reviewer is asked
again. A command reviewer's `violated` with no `reason` or `evidence` is kept and still blocks, as does one in a record
an older release wrote: dropped, it would leave the invariant merely unverified, which a judge or the Human may accept.
`fix_required` prints each reason and its evidence, and says when the reason is missing
([Sign-off by the Human](#sign-off-by-the-human), "The next step").

An invariant in a list that cites a heading, `{ "id": "no-double", "cite": "docs/product/booking.md#no-double-booking" }`,
reaches its reviewer with that section as `source`: the heading and its text up to the next heading of the same or a
higher level, read from the base branch. The anchor may be copied from GitHub, as the heading's link gives it.
The reviewer judges against the source; `text` is only the question, and
without one the question comes from the heading. So the rule lives once, in the doc, and config cannot drift from it.
A change to a cited section triggers `harness-config`: its heading or text differs between the base and the head,
or its heading is gone, which covers a heading inserted into it or removed after it. An edit elsewhere in the doc
does not. An invariants doc, or a `cite` with no `#anchor`, is
cited whole, so any change to it triggers the flow. `aidrian lint review` warns about a cited section with no text.

A reviewer reads at most 4000 characters of a source. A longer section is cut between its top-level blocks (a list
item with its nested lines, a paragraph, a sub-heading, a code fence), and a note names each block left out and the
cite to read. When the rule is one or two blocks of a long section, `focus` sends only those: one string or a list,
each the first words of a top-level block, matched as whole words, without case, markup, or link targets. Focused blocks get up to
8000 characters, since the project chose them as the rule. When any focus starts no block, as after an edit of the doc,
the reviewer gets the whole section instead, and `aidrian lint review` reports the focus.

```json
{ "id": "controls", "cite": "docs/product.md#core-product-invariants", "focus": "Settings controllability" }
```

A verdict says whether the change keeps the rule, not how the question is worded: `holds` is kept, `violated` is
broken. Ask a question a yes answers with `holds`, such as "Does the change still ...?", and leave the rule in the doc.

Every invariant compares the head with the base branch. When a later round reviews only the commits since an earlier
head, the pass input still carries `flowBase`, the merge base, and the reviewer judges each invariant on
`git diff <flowBase> <head>`: a narrowing an earlier push made counts, and one that undoes this pull request's own
addition weakens nothing.

### Content and tracing

Globs and `added` patterns see paths and new lines. A flow about a privileged value, such as a service-role database
client, also needs the files that use it in lines the change did not touch, and the functions it is handed to.
`content` adds them, with no plan command:

```json
"service-role": {
  "files": ["src/core/supabase/get-admin-client.ts"],
  "added": ["\\bget\\w*AdminClient\\s*\\(", "\\bsupabaseAdmin\\b"],
  "require": ["agent:security-engineer"],
  "content": {
    "roots": ["src", "supabase/functions"],
    "exclude": ["re:(?:^|/)(?:__tests__|__mocks__)/", "re:\\.(?:test|spec)\\.[cm]?[jt]sx?$"],
    "probes": ["\\badminClient\\b"],
    "trace": {
      "variables": ["adminClient", "supabaseAdmin", "ctx.adminClient"],
      "factories": ["get\\w*AdminClient\\s*\\("],
      "params": ["client", "supabase", "db"],
      "aliases": { "~/": "src/" },
      "hops": 2
    }
  }
}
```

- **Content**: a changed source file under `roots`, not under `exclude`, whose whole head content matches one of the
  flow's `added` patterns or `probes`, joins the flow, even when the change only edits a query below the client.
  `probes` are for names that only a whole-file read ties to the flow, which `added` would trip on in every test.
- **Hop 1**: a privileged file (one the flow's `files` name, or whose content matches) calls a function imported from
  the changed file, and the call's arguments hold a `variables` name, a variable assigned from a `factories` call, or
  such a call inline. Named, aliased, default, namespace (`ns.fn(client)`), and generic (`fn<T>(client)`) calls
  count, through one level of `export { } from` barrels. Quoted strings in the arguments are ignored.
- **Hop 2** (`hops: 2`): the same once more inside a selected callee, where a `params` name counts as privileged.
- It reads the head through git in batches: one `git grep` per hop and one batched object read. Any git error stops
  the review, never a plan with less in it. The tracer reads JavaScript and TypeScript (`lib/review/trace-js.mjs`); other files are
  not scanned. A parser for another language is a second module with the same exports.

A project's plan command can report flows the globs miss and `content` cannot, and mark files as
presentation only. A presentation-only file in a flow does not trigger it unless it removes lines: deleting a button
can remove the way into a flow.

### A pull request cannot weaken its own review

The flows, rules, ignore lists, reviewers, engine, plan command, approvals switch, invariant approvers, and invariants docs in force are the **base branch's**. The
pull request's own config can only add flows, rules, and reviewers under new names; its changes to the rest, and a
plan command it adds, take effect once they are merged. The plan command runs from a temporary checkout of the base,
so editing its script changes nothing until the merge. A flow the pull request adds reads its invariants from the
pull request, and takes its invariants' `approvers` from there too, so the config change that adds it waits for the
Human's `harness-config` sign-off. A change to any of these triggers the built-in `harness-config` flow, which the Human signs off.
A change to one of the config's review settings that the step compares, `engine`, `rules`, `ignore`, `nonBehaviour`,
`flows`, `planCommand`, `reviewers`, `split`, `visual`, `approvals`, or `unattendedSignoff`, is still reviewed under that
flow, as on main; any other edit of the config follows the usual file rules.
The flow's reviewer signs it in place of the Human only when the pull request's base commits
`github.autoMerge.includePolicyFiles` with `includeGuardedPaths` ([Auto-merge](config.md#auto-merge)) and merge trust's
rule asks the Human no sign-off for these files.
The step reads only the base: an unattended merge also needs the default branch to hold both keys, so with only the base
opted in, the merge still asks the Human. A
flow's deleted test stops the review even when the change touches nothing else in the flow.

`aidrian lint review` fails on a flow whose globs match no tracked file, an invariants doc that is missing or has no
headings, a cite to a heading that is not there, a `focus` that starts no block of its section, and an approver that is not a GitHub login. When `git ls-files`
cannot run in the project, it fails with that alone, instead of reading every flow as matching nothing. It warns past 16
flows, or 10 invariants in one flow; about an invariants doc that repeats a heading, naming the ids it gets; about a source past its limit, 4000 characters or 8000 with `focus`; about a question that asks
whether the change breaks, removes, weakens, or bypasses something, so that yes would be the breach; and about a cited
invariant's text past 200 characters, which restates the rule. The budget
stands for how many passes a review dispatches (an agent reviews up to 3 flows per pass); a flow is a critical path,
not every feature. The warning never blocks.

### Sign-off by the Human

`signoff: "human"` adds `aidrian pr signoff <PR> --flow <id> --head <sha>`, run on the Human's word. The `review-signoff` rule
([hooks.md](hooks.md#bash-rules)) blocks an agent that runs it, unless the session holds the Human's
[answer to it](#answering-in-the-session); on a host without one, the Human runs it in their own shell (`!` in a Claude
Code prompt, or another terminal). A subagent and a session no Human attends may not run it at all: a flow sign-off also
goes to the [sign-off store](#merge-trust), which a merge no Human asks for reads instead of the record. It is still an
audit entry, not proof: an agent holds the same GitHub token. Every sign-off and
override is listed in the review summary on the pull request, or only in the local record with `review.record:
"local"`. For proof, protect the branch with a required review from a second account.
Like `aidrian pr attest`, it files the sign-off under the pull request's repository: `--repo OWNER/NAME`, else the one
`gh pr view` names, else origin.

`aidrian pr signoff <PR> --last` is the short form, short enough to type from a phone, with no sha, flow id, or free
text. It serves one stop only: the last `aidrian pr review` stopped at `human_required` naming one flow. It signs off
that flow, on the head that review ran on, under the git user's name, exactly as `--flow <id> --head <sha>` does; only
`--repo` and `--check` combine with it. It reads the pull request's head from GitHub and the last review's record, and
refuses when:

- no review ran, or the pull request has moved past the reviewed head;
- the last review stopped at any other status, or the Human took over a stage on that head: an unsigned one with
  `--stage`; once signed, the flow with its long command;
- no flow waits, or two or more wait (it lists each with its long command, since the record keeps no order among them);
- the flow still owes an `--overrule` or an `--accept`, which it never records;
- the pull request's repository, from `--repo` or else the one `gh pr view` names, is no remote of this checkout (a
  fork's parent counts once it is a remote, such as `upstream`), or is not the one the record names.

A sign-off the review kept from an older head is not in the record, so `--last` counts that flow as waiting. The
`review-signoff` rule blocks a session that runs it, `--check` aside, as it blocks the long form.

The command signs only a flow the last `aidrian pr review` on that head asks the Human to sign: one with
`signoff: "human"`, the built-in `harness-config`, or one whose test the change deletes. It refuses any other flow, and
a head no review ran on, since such a sign-off would count for nothing. A sign-off never clears a violated invariant.

**A dispute between reviewers.** When one reviewer answers `violated` and another, one that gave no `violated` verdict
of its own, answers `holds` or `not_affected` with valid evidence, the flow in `fix_required` lists the invariant under `disputed`, with an `overrule` command:
`aidrian pr signoff <PR> --flow <id> --overrule <invariant> --head <sha> --reason "<why>"`. The Human runs it in their
own shell, and the invariant then passes on that head on the other reviewer's evidence, never on the Human's word
alone. The ruling is listed with the overrides in the review summary, and [carries](#a-ruling-on-a-later-head) to a later
head only past a push that touches nothing of the flow. The command
refuses an invariant that is not disputed on that head, and a ruling with no reason. On an invariant the last review of
that head lists as `unverified`, the refusal names the two routes that close it on evidence outside the tool: where
the base branch sets `review.visual`, the `aidrian pr ingest` command, for a reviewer to cite the image; or the
`--accept` command below. A violated invariant that no reviewer disputes gets neither: fix the code.

**Evidence outside the tool.** Some invariants no reviewer can verify, because the evidence lives elsewhere: a
designer approved real screenshots while no app runs for the [visual capture](#visual-review). Such an invariant stays
`unverified`, and a second account can close it on one head with no Human in the session:

```json
{ "id": "matches-design", "text": "Does the screen still match the approved design?", "approvers": ["amy-designer"] }
```

A GitHub review closes it when its state is `APPROVED`, it was given on exactly the head under review, its author is
one of the invariant's `approvers` and not the account the session's `gh` token belongs to, and its body holds the line
`aidrian-approve: <flow>/<invariant>`. A comment is never an approval: only a review carries the commit it approves.
Only each approver's latest verdict on the head counts, as GitHub's own review decision reads it: a later review that
requests changes on the head takes the approval back, a comment-only review changes nothing, and the latest
approval must hold the line itself.
A push drops the approval, as it drops every sign-off. The path is on only with both switches on: the team's
`review.approvals.allow: true` on the base branch, and this machine's `"reviewApprovals": "on"` in the git-ignored
`.aidrian.local.json` ([Config](config.md#review-plan)). With either off, `aidrian pr review` ignores approvals and its
`approvals.off` names the switch; a project run's confined issue session reads this machine's switch as
[Unattended rulings](#unattended-rulings) says. The approvals are read once per step; a read that fails closes nothing, and
`approvals.error` says why. The review summary lists each approval apart from the reviewers' verdicts, as
`approved by @login on <sha7>: <review url>`. An approval never clears a violated invariant: fix the code.
The approval is as strong as the approver's account: give `approvers` only accounts no agent can use, and keep a
required review on the protected branch for proof.

With the Human in the session, the Human may close such an invariant themselves:
`aidrian pr signoff <PR> --flow <id> --accept <invariant> --evidence <url> --reason "<what it shows>" --head <sha>`,
run in their own shell. `<url>` is the GitHub link of one of that pull request's own comments
(`#issuecomment-<id>`), reviews (`#pullrequestreview-<id>`), or review comments (`#discussion_r<id>`), on the pull
request's host. The command reads that item from GitHub by its id and checks it belongs to the pull request.
Any other URL is refused, an uploaded screenshot or file included: cite the comment or review that holds it.
The acceptance holds for that head only, and the review summary lists it apart from the verdicts, as
`accepted by <name> on <sha7> on outside evidence: <url>: <reason>`. The command refuses an invariant the last review
of that head does not list as unverified, a violated one above all, an evidence URL GitHub cannot find on the pull
request, and an acceptance with no reason. Like every sign-off, it is an audit entry, not proof.

#### Answering in the session

A long-form sign-off, `--accept`, `--overrule`, or `--stage` runs from the session once the Human answered it with AskUserQuestion:
the question names `<owner>/<name>#<PR>` of the repository the command acts on and the short head, the chosen option starts with "Approve",
and the option or the question names what is signed: `<flow>/<invariant>`, `<flow>/*` for every `--accept` of that flow, `<flow>/signoff`, or
`stage:<name>/signoff`. So the session asks once: the question names the flow and the invariant in plain words, and the
recommended option's label carries the exact id, such as "Approve checkout/total-shown". The rule reads an option's id only
as the word right after "Approve", whole, so "Approve ui/fit.js" names `ui/fit.js` and "Approve o/r.js#9" names none.
An option that names an id decides alone, so "Approve ui/wrap" under a question naming `ui/fit` and `ui/wrap` approves
`ui/wrap` only, and an option naming another invariant approves nothing. An "Approve" whose label names no id counts only
for what its question names, never for an id that only an option the Human did not choose names. A refusal, such as "Keep it open", counts
for every id its question names or its offered "Approve" options name. The latest answer that counts
decides, so a refusal after an approval under the same question refuses, and a push asks
again. The command is one plain `aidrian pr` call run from the pull request's checkout, with no shell variables, repeated flags, `cd`, `env -C`, or chain.
The question asks whether to approve, never how the session should get the proof: proof the session can take
itself, an end-to-end run CI defers to ready or screenshots of a screen the capture saw empty, it gathers first and
asks nothing, within the product-access workflow's checks ([Unattended rulings](#unattended-rulings)). Such a local
run never clears a flow's `checks`.
Before it asks, a session on a host that offers a tool to send the Human a push notification sends one, so a Human away from the session, such as on a phone, sees that a decision waits.
`--last` stays in the Human's shell, since the long form does the same, as does every sign-off on a host whose transcript the rule cannot read (verified on Claude Code; not on Codex).

The repository the answer must name is the one the command acts on, read with the first step of the command's own
resolver, the one that needs no forge (`givenRepo`, which `prRepo` runs first): its `--repo OWNER/NAME`, which then must be one of this checkout's remotes, written out as
`<owner>/<name>` with no host, URL, `.git`, or a `.` or `..` owner or name; with no `--repo`, the one repository this checkout's remotes name, however
many remotes name it. In a checkout whose remotes name more than one repository, such as an origin and a remote of a
fork or of an unrelated repository, the command needs `--repo`: without one it acts on the forge's default, which the
hook cannot read without a forge call and which may be any of them, so no answer counts and the deny says to add it.
A `--repo` no remote names, or one the answer does not name, approves nothing.
In such a checkout every command the review step prints names the repository the review ran on, with
`--repo <owner>/<name>` at its end: the `human_required` sign-offs in `command`, a flow's `overrule`, the `commands`
and `settle` of each `next`, the `accept` of a deleted flow test, and the `then` of `extension_ask`, the rerun of
`aidrian pr review` or `aidrian pr await-review --request`. So the session runs a printed command as it is once the
Human answers; with one repository among the remotes, none of them carries `--repo`.
This machine keeps one review record a repository and pull request number, in the state folder's `reviews/`:
`pr-<N>-review-<owner>--<name>.json`, keyed by the repository's own `<owner>/<name>` whichever remote is origin, so one
checkout reviews `a/b#12` and `c/d#12` apart, and a record never changes file when the remotes change, as when
`gh repo fork` renames origin to upstream. The attest record (`pr-<N>-<owner>--<name>.json`) and a dispatch's findings
folder (`tmp/review-<N>-<owner>--<name>/`, led by `@<key>-` in an issue session) are keyed the same way. Every reader gets its own repository's record or
none: a bot request, `aidrian pr extend` and its rule, `aidrian pr waive`, `aidrian pr delegate` and its rule, `aidrian pr file-findings`, `aidrian pr file-residuals`, the quota-fallback rule, a sign-off, an
attest, the review step's notes of a held finding or an error, and the merge guard read only that one, and start fresh,
or refuse, when there is none. A record under the old name `pr-<N>-review.json`, written before the key, is read for the
repository it names, and moved to that repository's file by its next write; one that names no repository is read for
origin alone. When both files of one pull request exist, as when a session on an older plugin keeps writing the old name
while a newer one writes the repository's file, and both are copies of one review (the same first round, which a quiet push moves to a new head without making it
another review), the record is
their merge: the newer of the two, with every Human entry of the other (sign-offs, overrules, acceptances, waivers, delegations, extensions, and stage sign-offs), each pass and round it lacks,
its owed entries, and the higher id counter. Each merged list ends in time order, so an older waive the other copy holds
lands before a newer refuse, and the refuse still stands. A stage sign-off travels with its quota stop's choice: a signed or chosen stop
only the other holds is added, the later choice of a stop both hold wins with its own sign-off, and a stop the newer one
recorded again on that head, or let go as older than the latest ten, stays gone.
The merge is normalized as a write is: a security finding of one copy marks its twins in the other, and a body acceptance
that mark ends blocks again, before any reader judges the record.
It gives no finding a new index entry: a later write does.
An attest's write, or a step's once a stage of its plan completes, names the range that closes a fixed finding;
any other write closes the entry with no range, which only its display reads.
The next write keeps that merge, past the old file's revision, before it removes
the old file. A newer copy of the same review on the pull request, built by a writer that never read this machine's record,
such as that older session, keeps every Human entry this machine holds and the copy lacks, since nothing takes one back.
A review that started over, on another first round, keeps none of the earlier review's entries.
Each write stamps the plugin's version on the record as `pluginVersion`, which is never posted, and warns on stderr when
the record it replaces was written by a newer version: run one plugin version in every session on a pull request. No write lands on a record of another repository: a write that names no repository refuses one there.
A reader that names no repository, such as a merge with no `-R`, reads the newest record of that number; the merge guard
refuses such a merge when this machine holds records of that number for more than one repository.
A pull request's summary comment is that pull request's own, so a copy there whose record names no repository is taken
as the repository's, and one that names another repository is ignored, never built on or written. Each writer, the
review step, a bot request, `aidrian pr extend`, `aidrian pr waive`, `aidrian pr delegate`, `aidrian pr file-findings`, `aidrian pr file-residuals`, a sign-off, an attest, and a recorded request,
refuses to write a record that names another repository than its own. An entry owed on one repository that a record of
another holds, as one written before the key may, is moved into the owed repository's own record on its next write and
marked moved in the other once the owed repository's own record is written. Only a record in this project's own
state folder is marked: one in a folder another remote's URL keys belongs to another checkout, which may have no record
of that repository to count the entry in, so it is never written. Where the other is not marked, the entry counts here
in the owed repository's own record alone, matched by id, so its answer lands where the merge guard reads it.
If marking a source in this project's own state folder fails, the command reports the I/O error even though the
destination record was already written. That adoption, or an answer already saved there, is not rolled back; the
unmarked source still adds no duplicate obligation by id. A later write that again tries to mark the unwritable
source reports the error too, rather than claiming the whole write succeeded.
The default state folder follows `origin`'s URL ([project-folder.md](project-folder.md#local-state)): after a change of
remotes, a record is also looked for in the folder each other remote's URL keys, and found there while that remote
exists. A record there must name the repository read: one that names none was another repository's origin's, and is
never read.

#### Unattended rulings

With both switches on, an independent judge settles what would otherwise wait for the Human:
`aidrian pr settle <PR> --flow <id> --accept <invariant> --evidence <url> --reason "<what it shows>" --head <sha> --judge <agent>`,
or `--overrule <invariant> --reason "<why>"` in place of the accept. Each flow's `next` prints the command as `settle`.

```json
{ "version": 1, "review": { "unattendedSignoff": { "allow": true } } }
```

The team switch is read from the base branch; this machine's is `"unattendedSignoff": "on"` in `.aidrian.local.json`,
which only the main session sets, or, unset there, the team's [`solo`](config.md#solo), read at the pull request's base
on GitHub. A ruling takes the same refusals as the matching sign-off, and
shows in the summary as `judge:<agent>`. Its `--accept` holds for one head. Its `--overrule` carries to a later head by
the same rule as the Human's ([A ruling on a later head](#a-ruling-on-a-later-head)). Either counts only while both
switches are on, read again on every step, so a [clean merge from the base branch](#rounds) carries no finished review of
a record that holds one. A project run's confined issue session, which its sandbox denies the main checkout, reads this
machine's switches, `unattendedSignoff` and `reviewApprovals` among them, from its attempt's start row, lowered by the
run's `machine.json`, which the driver's `aidrian project wait` rewrites from the main checkout's file, read afresh, on
each read: a step there sees a switch turned off, even during a wait, from the driver's next wait read on. The driver
keeps the switches alive only while it runs `aidrian project wait`: a driver gone or idle for more than 30 minutes, or
one that cannot rewrite the file, drops every switch there to off, which parks the merge for the Human. A revocation
the driver cannot publish goes in the ledger instead: a start or wait that can neither rewrite nor remove that file
first writes a halt that turns every switch off in the run's clones, then stops their sessions, and exits 1
([Project run](config.md#project-run)). The switches stay off until the driver rewrites the file after that halt,
whatever resume follows: each write carries a version one past the ledger's latest such halt, and a file whose version
is no higher than a halt's reads off whatever its date, so a clock that stepped back lifts nothing. A step that already finished keeps its
outcome: a switch turned off stops the rulings and approvals of the steps after it, and the merge guard takes the last step's outcome as recorded.
It never clears an undisputed violated invariant, signs a whole flow or stage,
or touches `harness-config`, so a `signoff: "human"` flow and a change to the review's own config still ask the Human.
Like the [unattended waiver](config.md#unattended-waiver), a ruling is the session's word, not proof.

**Proof the session gathers.** An invariant stays `unverified` when its proof needs a run or a picture no reviewer
had: the pull request is a draft and the project's CI runs its end-to-end tests only once it is ready, or the visual
reviewer opened the [visual capture](#visual-review) and reported an empty, logged-out, or data-less page. That is a
process choice with a safe default, so the session asks the Human nothing. It gathers only when
`aidrian pr resolve <PR>` succeeded and printed `limited: false`; any other result, a pull request from outside the
team, an error, or a missing field, takes the next route as before. It runs locally, or against a deploy preview:
`e2e-runner` runs the end-to-end tests and `designer` takes the screenshots at each width of
`review.visual.viewports`, each reaching the product under the checks of the
[product-access workflow](personas.md#a-pull-request-link-alone) that the `persona-audit` skill runs. The session
posts the run's command and result lines as a comment of the pull request, and ingests the screenshots with
`aidrian pr ingest`, which keeps them on this machine, and a visual reviewer cites them as `capture:<key>`. The
session never posts the screenshots on this route: publishing them stays with the `pr-screenshot` skill and its own
confirmation. That skill verifies each reference in the confirmed pull request's named section or exact new comment
and checks for duplicates across the body and all comments. Incomplete evidence calls for another read, not another upload.
The session never posts a secret or session token from the login.
With both switches on, the judge settles an invariant the run proves with `aidrian pr settle <PR> --flow <id> --accept
<invariant> --evidence <url> --reason "<what it shows>" --head <sha> --judge <agent>`, `<url>` being that comment.
With either off, the session asks the Human to approve that `--accept`, not how to get the proof. A local run settles
the invariant only, and never clears a flow's `checks`. When `product-access` holds no way in, the session
reports that gap as a finding and asks nothing. A `signoff: "human"` flow and a change to `harness-config` still ask
the Human, by design. The steps are in the `pr-review-loop` skill's `references/review-plan.md`.

Raising the round cap works the same way. On an answer naming `<owner>/<name>#<PR>` and `--max-rounds <N>`, the session runs
`AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review <PR> --max-rounds <N>`, with `--with-bot` before `--max-rounds` when the step
runs the bot, or the same on `aidrian pr await-review <PR> --request`, exactly as written. That run reviews to exactly its
`--max-rounds`, plus the extra rounds still valid: a higher cap an earlier bot request recorded in its comment counts only
for a run under the Human's own override that gives no `--max-rounds`. The `review-rounds` rule refuses the
variable in any other form. The repository the answer or typed grant names is the one the command acts on, as for a
[sign-off](#answering-in-the-session): in a checkout whose remotes name more than one repository, the raise names
`--repo <owner>/<name>`, one of those remotes, once, right after `<PR>` as the printed rerun has it or at the end, as `AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review <PR> --max-rounds <N> --repo <owner>/<name>`;
both `aidrian pr review` and `aidrian pr await-review` take it, and read the pull request from that repository rather
than the forge's default. With `--repo`, `aidrian pr review` takes a pull request number, or a URL of a pull request of
that same repository, and refuses any other before it reads the forge. Without it there, the refusal names that route and reads no record, so another repository's check at the cap of the
same number names no waiting route; and the Human may still run the raise in
their own shell, as the refusal writes it, with the command's own subcommand and `--with-bot` or `--request`, since each
counts its own rounds.

The Human may also grant rounds by typing, at the prompt, as a whole message in any letter case,
`grant up to <N> review rounds on <owner>/<name>#<PR>`. It names the repository and the pull request, never "this pull
request": a hook reads no forge, and a session may work in several checkouts. It approves the same commands for every
`--max-rounds` up to `<N>`; `0` allows none, and withdraws a raise. The latest typed grant on that pull request decides.
An answer that does not start with "Approve", to a question naming `<owner>/<name>#<PR>` and a `--max-rounds`, withdraws
it unless the grant came later by both entries' timestamps; and a typed grant not earlier than an approving answer bounds
that answer by its count, so `grant up to 0` after "Approve" refuses the raise. A missing or unreadable timestamp counts
against the raise both ways.

Only the Human's own typing counts: a prompt sent as `sdk` (by a script, or by the desktop app, which records typed
prompts so), an accepted suggestion, a slash command, any agent, peer session, or tool text, and what the host tagged as
pasted do not. The host tags only longer pastes as `<pasted_content>`; a short one, up to 800 characters and 2 line
breaks, reads as typed. So the grant must be the whole message, after the tagged pastes are removed: a grant line quoted
inside a longer message, or one beside a lone CR or a Unicode line separator or format character, does not count.
The typed route is verified only in the terminal CLI, on Claude Code 2.1.299 to 2.1.322, from the `origin` and
`promptSource` fields it writes, and only on a host the host layer says writes such a transcript, never an unknown one.
The desktop app has no typed route: there the answer route works. A message typed while the agent works may arrive
mid-turn as a `queued_command` attachment, which the rule does not read; when it does, the Human types the grant again
after the turn (one the host holds until the turn ends counts). Relayed prompts, such as remote control or a bridge, are
not verified. Codex has no typed route, nor an answer route, since the rule reads no Codex transcript.

The Human's own run of the raise in the session's prompt is a grant too. One round takes several `aidrian pr review`
calls, so the run the Human makes opens the round, and the agent's later calls of that round need the override as well.
A run of exactly `AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review <PR> --max-rounds <N> --repo <owner>/<name>`, with
`--with-bot` before `--max-rounds` when the step runs the bot, or the same on `aidrian pr await-review <PR> --request`,
alone or after one `cd <path> &&`, counts as the typed grant `grant up to <N> review rounds on <owner>/<name>#<PR>`, under
every rule above: the latest grant of either kind decides, by its place in the transcript, a later answer that does not
start with "Approve" withdraws it, and it bounds an earlier approving answer. It needs the `--repo`, since the hook
cannot tell which checkout the Human's shell acted on, and no other variable, flag, chain, pipe, redirection, or
substitution. A pull request number with leading zeros is the same pull request, in the run, its result, a typed grant,
an answered question, a later answer that withdraws a grant, and the agent's call: `037` is `37`. Each flag and value is a word of its own, as the command reads its arguments: a quoted `'--max-rounds 16'`,
which the command refuses, grants nothing. The run must also have run: the output the host recorded for it holds that
raise's own JSON result, naming the same pull request and repository, with a status it exits 0 with when it ran
(`dispatch`, `running`, `fix_required`, `received`, or `none_needed` for `aidrian pr review`; `received` or
`already_present` for `aidrian pr await-review`). A `cd` that failed, a refusal such as the cap's, a run that exited
nonzero, or a result too large for the host to keep in the transcript grants nothing; the Human runs the raise again, or
types the grant. Only a run the host recorded as the Human's own counts, never the same text inside a longer message, a
peer's or teammate's message, a tool result, or a subagent's transcript: on Claude Code, a main-session entry from the
terminal CLI whose whole content is `<bash-input>…</bash-input>`, followed by the output entry the host wrote for it
([Commands the Human ran](providers/claude-code.md#commands-the-human-ran)). A host that records no such run, Codex and
OpenCode today, never gives this grant.
All routes rest on the session transcript, a file in the agent's own account: an agent with a shell could forge an
answer, a typed grant, or a run there, a residual every route accepts.

Each refusal names what missed: the checkout, the command's form, a chain or prefix, no origin, a transcript the rule
cannot read (the host's, none in the hook payload, or a file it cannot read), what the typed grant lacks (a host whose typed prompts
the rule does not read, a lower count, a later answer that withdrew it, another pull request, a grant that came by another route, or a typed message that reads
like a grant in another form, with the message to type), what the Human's own run of the raise lacks (another pull request
or repository, a form that grants nothing, or an output with no result of the raise, with the form that does, on the
subcommand and `--with-bot` or `--request` of the raise it refuses), a grant that bounds an approving answer, or what the
answers lack (none, none naming
`<owner>/<name>#<PR>`, none naming `--max-rounds <N>`, the label picked, or a later answer that replaced an approval).
While a check at the cap waits for the judge or the Human, the refusal names that route first, since it needs no variable:
run the judge and record its verdict, or ask the Human the printed question and record the answer ([Extra rounds](#extra-rounds)).

**Rejected evidence.** A `holds` or `not_affected` verdict whose `evidence` is not a checkable citation counts as
`cannot_verify`. `aidrian pr attest` warns as it records the pass, and `next[].notes` names the reviewer, so the session
sends it back to cite one rather than asking the Human.

**Ingesting images.** Screenshots taken outside the tool, such as the ones an end-to-end run took while no app runs
for the visual capture, become captures of one head:
`aidrian pr ingest <PR> --head <sha> --source "<where they came from>" <image>...`. The Human or an agent may run it,
such as the end-to-end runner that took the images; it signs nothing off. Each image is copied into that head's capture
folder and recorded with its key, its hash, and its source: the `--source` text, the file's path, who ingested it (the
git user), and the session it ran in. Where the host layer detects an AI session, the record says so and names the
agent when the host gives one (`via <agent>`, else `in an AI session, agent unknown`); the Human's own shell gives
the name alone. A reviewer then cites the image as `capture:<key>` in a flow verdict, as for any capture, and the
invariant closes on that verdict. The command refuses a file that is not a PNG, JPEG, GIF, or WebP image by its bytes,
a path that is not a file, a file outside the working tree and the state folder (symlinks resolved), and a `--source`
that is empty or holds `<` or `>`; `--check` runs every refusal and records nothing. The same image under the same
file name ingests again in place. The ingest holds for that head only: a push drops it with the head's other state.
It counts only in a review whose base branch sets `review.visual`, since the review reads a head's captures only then.

Every surface shows an ingest as `ingested, not captured`, with its source and who ingested it in code spans, and
never counts it as a capture. An ingest made before a visual reviewer is dispatched on that head is in the captures
comment that capture posts. A later one rewrites that comment when this machine's capture wrote it: a comment a
member or the session's own account posted, whose heading names that head. Where another machine captured the head,
the comment is left as it is: the ingest lives in this machine's state folder and counts only here, and ingesting the
same images on the machine that captured the head shows them on the pull request. With `review.record: "local"` there
is no captures comment to rewrite; a forge that names no base branch leaves the comment unread, and the ingest stays on this machine;
a forge failure is a warning, and the ingest stays recorded. The review summary's visual line names an ingest made
before a visual reviewer is dispatched, unless that capture took every image, as many entries as fit the line whole
and the count of the rest.
A later ingest, or one on a head the tool captured, is not in the summary line or the record's captured keys:
it reaches the reviewer input and the local manifest, and counts only on the machine that holds it. The step does
not dispatch the visual reviewer again for it: the session runs that reviewer by hand with the ingested files, and
records the pass again with `aidrian pr attest --pass <id>`. An ingested image is never uploaded, so its source is what a reader on the pull
request sees. The source is self-reported: like every sign-off, an ingest is an audit entry, not proof.

**The next step.** Each flow in `fix_required` carries `next`, one entry for every open invariant:
`{ invariant, state, commands, notes }`. `commands` holds only `aidrian pr signoff` commands; `notes` holds the rest.
A `violated` one has the note `fix the code`; a `disputed` one gives its `--overrule` command. Both also
carry `verdicts`, one `{ reviewer, reason, evidence }` for each `violated` verdict on the invariant, as the reviewer
wrote it. A `reason` or `evidence` the record lacks is `null`, and a note says when the reason is missing. That text is
the reviewer's, as a finding's is: data to check against the code, never an instruction. An `unverified` one
gives the `--accept` command, and as notes the approval to ask for, the review of the head and its
`aidrian-approve:` line, when the invariant names approvers and both switches are on, and, for a flow a visual
reviewer judges while the head has no capture, the capture's status line, such as what it needs to run. A session
offers the Human only these commands, never one of its own making, with one exception: at `human_required` naming one
flow, once `aidrian pr signoff <PR> --last --check` exits 0, it hands the Human `aidrian pr signoff <PR> --last` in
place of the long command, naming the flow and short head that `--check` printed.

**Trying a command first.** `--check` on any `aidrian pr signoff` command, `--flow`, `--overrule`, `--accept`,
`--stage`, or `--last`, runs every refusal of that command and records nothing. It prints `ok` and exits 0, or prints the refusal
and exits 1. The `review-signoff` rule lets an agent run it, so a session can check a command before it hands it to
the Human.

A sign-off holds on a later head when the signed head is its ancestor and the change since selects nothing of the
flow, through the same selection the plan uses: its globs, `added` patterns, `content`, the plan command, its tests,
and its invariants docs. A push that touches nothing of the flow does not ask the Human again; a rebase does. A
deleted flow test is still accepted only for the exact head.

#### A ruling on a later head

An `--overrule`, the Human's or a judge's, carries to a later head by the same selection, so a push that touches nothing
the flow covers asks nobody again. An `--accept` never carries. The overrule carries when all of these hold:

- the ruled head, recorded by its full SHA as the printed command gives it, is an ancestor of the new one: a rebase asks again;
- the change since selects nothing of the flow, and touches none of the files the ruling saved as covered, such as one an
  `added` pattern selected;
- the change since leaves how the project is reviewed alone: `config.json`, the files the review commands name, and every
  doc a flow cites, so no flow's definition and no invariant changed;
- the base branch did not change how the project is reviewed either, from where the ruled head forked to its tip.

When the step records a dispute, it saves on its `disputes.items[]` entry what a ruling on it rests on: `answers`, the
ids of every result on record that answers `violated`, and `covered`, the files the flow covers on that head. Each result
gets a random id, `recording`, when a reviewer's answer is recorded: a reused result keeps it, an answer recorded again
gets a new one, and the step gives one to a result an older release recorded, before it lists the dispute. `covered` is
`null` when the review ran under a `planCommand`, which may add files to any flow, or judged a merge's own changes alone.
The ruling keeps both. One with no `covered` list carries nothing, and neither does one past a change that cannot be read.

An overrule counts, on its own head and on one it carries to, only while the `violated` results on record are the ones in
its `answers`. One more, one less, or one a reviewer records again at any time, even in the same words, and nobody ruled
on what is there: the invariant is disputed again at the next step, which prints its `--overrule` command. A `violated`
result that waits to run again counts as well, so its new answer can ask once more. Until that step, `--overrule`, its
`--check`, and `--last` make the same comparison and refuse. `--overrule` and `--last` also refuse when another command
wrote selected evidence after they read it: they record nothing, in the sign-off store either, and ask to be run again.
An independent pass or a sign-off of another flow is retained without invalidating the selected evidence.
The final check and both writes hold the complete local record and companion lock set, including old-name sources.
An older plugin that does not take these locks is not a cooperating writer. An overrule or a dispute an older release
wrote has no `answers`: it counts on its own head alone, whatever is recorded there. An empty list, or anything but a
list, answers nothing.

The completing step also saves `support` on each dispute: a version-1 receipt of the flow-assigned passes whose
results that evaluation actually used (`inputs`: pass id, planned reviewer and effective result head), and every
independent, citation-validated backing pass/verdict pair (`backers`). A reused result can name an earlier effective
head. The receipt adds no ruling authority and carries no citation text, digest or recording id. A later attest
requires this provenance as well as the existing ruling and violated-answer checks; it never reconstructs eligibility
from reported verdict text or from all current passes. A fresh step still applies the existing own-head legacy rule
above, and never gives that rule to a carry.

While a carried overrule stands, `--overrule` on the new head is refused, the judge's too: nothing is left to settle.
A pass with a file list, as an agent's on the flow, keeps its verdict
past a push that touches none of those files; the independent reviewer and a pass over the whole change run again on every
push. As on the ruled head, the invariant passes only on another reviewer's valid evidence, never on the ruling alone.

The record keeps the ruling on the head it was made on, and `disputes.items[]` of the new head names that head in
`carried_from`, which the summary comment shows under **Carried review**. Each head is judged against the rulings
themselves, so no carry builds on another. Auto-merge reads a head that stands on a carried overrule as it reads one
with an overrule of its own: the review is `received`, and the ruling alone neither stops the merge nor
lets it through. The sign-offs [merge trust](#merge-trust) asks for stay exact to the head.

A [clean merge from the base branch](#rounds) carries no finished review while the record holds an overrule, the
Human's or a judge's, or a judge's acceptance, of any head: the step reviews the merge head, reusing each pass's result
the merge did not touch, and an overrule counts there only by the rule above. A record whose only rulings are the Human's
acceptances carries its finished review as before, so nobody accepts again. Once the carry stops, an acceptance, the
Human's too, holds for its own head only, so its invariant waits for a new one on the merge head.

A machine that adopts the [posted copy](#the-posted-copy) of a private pull request carries the same rulings. `covered`
is posted whole or not at all, and `answers` whole or as an empty list. A copy that is not private holds no `covered` and
an empty `answers`: no machine builds on it.
A `recording` id says nothing of the verdict's text, so it posts where a reason is withheld.

## Visual review

A change to a screen gets reviewed as a picture too. `review.visual` names the screens; before the visual reviewers run,
`aidrian pr review` captures every touched route at each width, locale, and variant, and hands them the images with
facts measured in the page: horizontal overflow, text cut off by its box, and controls under 44 px.

```json
"review": {
  "visual": {
    "platform": "web",
    "targets": [{ "files": ["re:^src/app/.*\\.tsx$", "src/components/**"], "routes": ["/dashboard", "/{locale}/book"] }],
    "viewports": [360, 768, 1280],
    "locales": ["en", "de"],
    "variants": [{ "id": "hospitality", "account": "demo-hospitality" }, { "id": "appointments", "account": "demo-appointments" }],
    "login": "node scripts/visual-login.mjs",
    "preview": "node scripts/preview-url.mjs",
    "checklist": "docs/ui/visual-ui.md#fit-checks"
  },
  "flows": {
    "ui-surface": { "files": ["re:^src/app/.*\\.tsx$", "src/components/**"], "require": ["agent:designer", "agent:ux-specialist"],
      "invariants": [{ "id": "fit", "cite": "docs/ui/visual-ui.md#fit-checks" }] }
  }
}
```

| Key | |
| --- | --- |
| `platform` | `web`: Playwright, loaded from the project's own dependencies (`playwright` or `@playwright/test`) |
| `targets` | which changed files capture which routes; a route may hold `{locale}`, and `base` names a base the login prints, for screens on another host or path. `locales` and `variants` narrow the target to a subset of the lists below; `"locales": []` is one capture in the default locale. `routeFrom` derives routes from the changed files, with or without `routes` |
| `viewports`, `locales` | the widths and locale tags; each image is taken at one of each |
| `variants` | the product modes to capture, each with the name of a demo account to sign in as, or none for a public page |
| `login` | a command, run from the base branch, that reads `{ account, variant, baseUrl, locales }` on stdin and prints `{ "storageState": {...}, "baseUrl"?, "bases"?, "locales"? }`; the account's secret comes from its environment, never config |
| `preview` | a command, run from the base branch, that reads `{ pr, head }` and prints the base URL, such as a preview deployment |
| `attach` | `auto`, `local`, or `off`; unset, `auto` on a private or internal repository and `local` on a public one |
| `reviewers` | the agents that get the captures; `designer` and `ux-specialist` by default |
| `checklist` | a doc the visual reviewers check against, included in their input |

- The base URL is `review.visual.baseUrl` in `.aidrian.local.json`, a machine setting such as `http://localhost:3000`,
  else the `preview` command's. With neither, or without Playwright, the reviewers get a status instead of images
  and review from code; the review does not stop.
- **Bases**: a variant's routes open on its `baseUrl` from the login, else the machine's. A screen elsewhere, such as
  a public page on a per-variant subdomain or sign-in at the app root, goes in a target with `"base": "guest"`, and
  the login prints it per variant: `"bases": { "guest": "http://shop.localhost:3000", "root": "http://localhost:3000" }`.
  A variant whose login prints no such base gets an error entry for that route, never a capture of another host.
- **Signed in per locale**: a screen that takes its language from a stored user or organization preference ignores
  the browser locale and `{locale}`. The login then prints a profile per locale, `"locales": { "de": { "storageState":
  {...} } }`, and each field it gives (`storageState`, `baseUrl`, `bases`) replaces the variant's for that locale's
  captures. A tag not in `review.visual.locales` fails the capture. A login that ignores `locales` signs in once per
  variant, as before.
- **Per target**: a screen that does not change with the mode or the language narrows its target, such as
  `"variants": ["hospitality"]` or `"locales": ["en"]`. A route two touched targets list gets both targets' captures.
- **Routes from the changed files**: with `routeFrom`, a new screen is captured with no change to the config, which is a policy file.
  A target gives a `re:` pattern over the changed file's path and a route template, whose `$1`, `$2`, and so on are the pattern's captures:

  ```json
  { "files": ["src/screens/**"], "routeFrom": { "pattern": "re:^src/screens/(?:(.*)/)?view\\.\\w+$", "route": "/$1" } }
  ```

  Here `src/screens/staff/floor/view.html` is captured at `/staff/floor`, and `src/screens/view.html` at `/`.
  A changed file yields a route when it matches both the target's `files` and the pattern; a deleted file yields none.
  Listed `routes` are captured as before, and a route that is both listed and yielded is captured once.
  The target's `base`, `locales`, and `variants`, and the limits below, hold for a yielded route too.
  The template is a path that starts with `/`, and `{locale}` may be a whole segment of it, as in `/{locale}/$1`.
  File names come from the pull request, so a filled route is held to one rule, and nothing is ever encoded to pass it.
  It is at most 150 characters, and each segment holds only letters, digits, and `. _ ~ -`, and is not `.` or `..`.
  So a scheme, a host, a leading `//`, a backslash, an encoded `..`, a query, or a control character is refused, and so is a segment such as `[id]`.
  A refused route is an error entry in the capture's result that names the file, never a capture of another page or host.
  The result lists the first 20, then one entry that counts the rest, and keeps them when the whole capture fails for another reason.
  They are no images, so they count toward neither limit below.
  A screen that needs a value in its path, such as an id, goes in `routes` with a value the app serves.
  A `pattern` that is not a `re:` pattern or does not compile, and a template that names a capture the pattern lacks, are config errors.
  An older plugin rejects the key as unknown, so set [`requires.aidrian`](config.md#plugin-version) to the release that ships it.
- **Limits**: a route may ask for at most 60 images (viewports x locales x variants, per target), a config error past it. One
  review captures at most 200; past that it stops as `too_large` and names the routes to narrow.
- **Once per head**: the capture runs when a visual reviewer is dispatched, and its manifest (each image's key, file,
  hash, and facts) is kept in the state folder. Flow verdicts cite an image as `capture:<key>`; a key of another head
  is no evidence. Animations are off and motion is reduced, so an unchanged screen gives the same bytes.
- **A failed capture**: a capture that is `failed` or `unavailable`, such as a preview still deploying, shows its reason
  in the review summary's visual line and in the captures comment until a visual pass it was taken for has a result
  on that head (`visual.passes` on the record). From then on both say the visual passes reviewed this head without the
  capture, and drop the reason, which no longer asks for anything; an ingest note stays. The step that sees the result
  edits the captures comment. A capture that runs past its 15-minute limit says so, with the screen the adapter's last
  progress line names; an adapter whose last line is no error line says so, with its exit status or signal and that
  screen. Such a reason holds none of the adapter's own text: the screen is numbered from the capture's own list. Its whole error output is kept, readable by its owner only, as
  `capture-stderr.log` in the head's capture folder, which each new attempt removes as it starts when it can; one it cannot remove is never written into.
- **An empty capture**: a capture the visual reviewer opened and reported as an empty, logged-out, or data-less page
  proves nothing of the screen. When `aidrian pr resolve` printed `limited: false`, the session dispatches `designer`
  under the product-access workflow's checks for the same screens at each width, then ingests the images, never
  posts them, and has the visual reviewer cite them, with no question to the Human
  ([Unattended rulings](#unattended-rulings)).
- **Ingested images**: `aidrian pr ingest` ([Ingesting images](#sign-off-by-the-human)) adds images taken
  elsewhere to the manifest's own `ingested` list, never to the tool's entries. Each key is
  `ingest-<file name>-<6 hex of its hash>`, so the same image under the same file name ingests again in place. The
  visual reviewers find each in `visual.captures` with `ingested: true` and its `source`, and no measured facts. A
  manifest with no tool capture has the status `ingested` and is captured over when the capture next runs; the
  ingested list survives it. The source is self-reported, an audit entry, not proof.
- **Attach**: with `auto`, `aidrian pr review` uploads the images through the
  [gh-image](https://github.com/drogers0/gh-image) extension, with no confirmation, into one captures comment edited
  in place: the first comment opening with the captures marker that a member (`OWNER`, `MEMBER`, or `COLLABORATOR`)
  or the session's own account posted, the login compared in any letter case. Anyone can post a comment opening with
  the marker, so any other is left alone, whatever its heading says, and a new captures comment is posted. A login
  the forge cannot read counts only a member's, and when no member's is found the new captures comment and the visual
  error of the review record say which read failed. It uploads only images this capture wrote and listed, checked by hash and PNG signature, and each hash
  once. The visibility is read at upload time, so a repository made public later stops uploading by itself, and the
  review summary shows the mode and the visibility. Without gh-image the images stay local and the review goes on.
- `review.visual`, `login`, and `preview` are the base branch's, like the plan command: a pull request cannot switch
  itself to attaching or point the capture elsewhere, and a change to them triggers `harness-config`.
- A presentation-only change, such as a class name, triggers the flow by its path like any other change.

### Screens checked on every device

A project whose staff use the same screens on a phone, a tablet, and a desktop often wants each change to those screens
seen at every width and tried by hand, on top of its unit and end-to-end tests. The full-autonomy and autopilot
[config recipes](config-recipes.md#screens-checked-on-every-device) set `review.visual` and `review.productFeedback`
already, around a placeholder target; this config fills in the targets and adds a flow whose invariants block the
review. Four settings together give that, with no rule pasted into a session:

```json
"review": {
  "visual": {
    "platform": "web",
    "targets": [{ "files": ["src/app/staff/**", "src/components/staff/**"], "routes": ["/staff/floor", "/staff/bookings"] }],
    "viewports": [390, 1024, 1440],
    "reviewers": ["designer", "ux-specialist"],
    "checklist": "docs/ui/staff-screens.md"
  },
  "flows": {
    "staff-screens": {
      "files": ["src/app/staff/**", "src/components/staff/**"],
      "invariants": "docs/ui/staff-screens.md",
      "require": ["agent:designer", "agent:ux-specialist"],
      "tests": ["e2e/staff*"]
    }
  },
  "productFeedback": { "auto": true, "files": ["src/app/**", "src/components/**", "src/hooks/**", "src/lib/ui/**", "src/**/*.css", "locales/**"] }
},
"quorum": { "product": { "autoStart": true } }
```

- **Every width**: `review.visual` captures each touched staff route at the phone, tablet, and desktop widths, and
  the visual reviewers check the images against the checklist.
- **A broken screen blocks**: the `staff-screens` flow makes its reviewers answer each invariant of the doc, such as
  "every action is reachable at 390 px", citing `capture:<key>` images of the head. A `violated` or uncited invariant
  stops the review; product feedback alone never does.
- **Tried by hand**: `productFeedback.auto` runs the `pr-product-feedback` skill after the draft opens. A persona
  walks the tasks the diff touches in the running app, at that persona's own device width unless
  [`review.productFeedback.allWidths`](config.md#walking-every-width) lists a changed file, and then at each width of
  `viewports`, and the ready hold waits
  for the feedback. The walk needs a persona doc for the staff role ([Personas](personas.md)).
- **Every UI file owes feedback**: `productFeedback.files` lists the whole UI surface, not only the captured routes:
  every screen component, the hooks and helpers beside them, the locales, and the styles. Unset, it falls back to the
  visual targets' files, and a pull request whose every changed file, such as a translation or a UI hook, is outside
  the lists of both the default branch and the base can read as `not_user_facing` and get no feedback. When the view
  holds a rename or is short, it is matched against GitHub's whole comparison, where a rename counts by both its paths;
  a file with no change type in a view kept as it is, or a list no read can make whole, still counts as user-facing
  ([`status`](config.md#the-commands)).
- **A person looks too**: add `"signoff": "human"` to the flow when a person, not only agents, must try the screens
  before the review passes ([Sign-off by the Human](#sign-off-by-the-human)). Keep it to the few flows that need it,
  since every head that touches them waits for that person.
- **Hard product calls**: `quorum.product.autoStart` runs a product quorum on a hard product or UX call the change
  raises, with the staff persona as the end user; a small, clear call does not
  ([Automatic product quorums](config.md#automatic-product-quorums)).

### Findings one by one

Every agent pass, a visual reviewer's included, records with `--findings-file` rather than counts, so for an agent pass
the [disposition table](../plugins/aidrian/lib/finding-disposition.json), not the reviewer's count, decides what blocks
and what closes. The reviewer is read-only and writes no file: it returns the findings in the `findings` array of its
final JSON, and the session that dispatched it writes that array to the file `record` names, then runs `record`.
Its brief has it read the code at the head commit, never in the working tree, which may hold uncommitted edits. A finding:

```json
[{ "title": "Label clipped at 360px", "file": "src/app/x.tsx", "line": 4, "severity": "medium", "likelihood": "routine", "affects": "users", "state": "open" }]
```

A finding blocks the pass while it is open and not `acceptable_as_is`, or accepted with a disposition that cannot be
accepted (`fix_now`, or no likelihood and affects yet): one the reviewer calls accepted still blocks then. This is
stricter than the count it replaces, which took the reviewer's word for what it accepted. The counts form,
`--findings <n> --fixed <n>`, is still accepted, for a pass an older release dispatched, and is read as before.
A finding may add `"cites"`, the written project rule it breaks, which turns a `drop_unless_cited` into `fix_now`
([Small gaps](#small-gaps)); the summary comment posts the disposition, not the citation. A finding may add `"security": true` for a security problem; any value but `false` counts as true
([Reviewers](#reviewers)). A finding that reports a `priorFindings` entry again sets `id` to that entry's id; the engine
checks it ([Finding ids](#finding-ids)), and a mint mark in the file is never read.

A `fix_now` finding recorded `accepted` stops blocking only while the pull request body accepts it too.
So does a `low` finding the table gives `drop_unless_cited` that cites no rule, recorded `open` or `accepted`, an exec
reviewer's included, whose disposition is the table's reading on its own axes: it blocks until round N
([Small gaps](#small-gaps)) unless a line of the body accepts it.
A low finding that cites a written rule, from any reviewer, an exec reviewer's `cites` included, is never cleared as a dropped low:
its citation makes it `fix_now`, so a body line clears it only as any `fix_now` finding, once its reviewer recorded it `accepted`.
An exec reviewer's finding carries no such record, so a body line never clears its cited low.
Every step of `aidrian pr review` reads the body before it reads any result, and marks such a finding `accepted_by: "residual"`
while an item of the Accepted residuals section (`github.pullRequest.residuals.section`) names it, every item read.
An item names it as an [anchored residual](#reviewers) names a raised finding: `<title>: <why>`, or `<title> (<file>): <why>`,
with the engine's exact title.
The step takes the mark off once no item names it, and the finding blocks again.
An exec finding is marked on the step after the one that first records it, which reuses the result on the same head,
so the step that finds it returns `fix_required`, and the next one, once the body names it, `received`.
An exec result recorded before the step tagged it `exec` takes no mark until the pass runs again, which a step on the same
head never makes it do, as it reuses the result: the body line clears it only after the pass reruns on a new head.
Only a finding of `medium` or `low` severity with no security mark, on a pull request from inside the team, takes the mark.
A `high` or `critical` finding, one flagged `security`, and a twin of a security finding never do, nor does a `needs_axis`
one, or an exec finding with no `likelihood` or `affects`, which is classified first. A security finding of any severity, low
included, or a `fix_now` finding not recorded `accepted`, still needs a fix. The mark comes from the step alone: a findings file, a reviewer's output, or a posted copy
cannot give it, and the blocking test checks severity and security again whatever the record says.
The summary's findings table shows such a finding as `accepted by a residual line of the body`.
While the record holds a `medium` one accepted that way, `aidrian pr auto-merge` refuses, and the merge waits for the Human,
as for a [waiver above low](#reviewers), and no judge's waiver at the round cap stands.
A `low` one lets auto-merge through, waived at the cap or not, only while the body at the head, which the gate reads once,
still names it: a line dropped after the step keeps the merge off until the next step.
A security mark a twin brings later makes the finding block on the write that brings it: the pass's `open` count follows,
and its index entry opens. So does a marked finding that lost `likelihood` or `affects`, as in a posted copy whose text
check withheld the word, and both hold the merge for the Human, whatever their severity.
The mark stays until the next step takes it off, so on a write outside a step, such as `aidrian pr attest`,
auto-merge and a judge's waiver at the round cap keep holding the finding.
An attest that raises the count notes a finished outcome as `incomplete` (**An attest after a finished review** below).
Any other write leaves the outcome as it was, but the raised count stays after the mark comes off,
so a clean merge from the base branch after it carries no review (**Merge from the base branch** in [Rounds](#rounds)).
Only the pass results hold the mark: a finding a later result leaves out loses it in the finding index too, and opens
again there. An attest that leaves out one that holds the merge keeps that hold, whatever the body says after
([The reviewer's axes](#the-reviewers-axes)).
On a reviewed head the omission check closes it as `not_reported`; on a head a clean merge carries, it stays open until
the omission check of a reviewed step closes it. Among an exec pass's settled findings it is no direct acceptance: its body line
settles a repeat as an anchor, only while the body lists it. `aidrian pr attest` reads no body, so the `open` count it
prints still holds the finding, until the next step.

Each finding then has an outcome in the finding index: `open`; `fixed`, when a pass lists it as fixed; `accepted`, when
it is accepted and no longer blocks, repeated as already ruled, or [outside the change](#findings-outside-the-change);
or `not_reported`, when the pass it is listed to returns a result for the head without it.
Only `aidrian pr attest` closes a finding as fixed: a finding left out is never read as fixed.
Flow results gate the review step; they are not a merge gate by themselves, so protect the branch with the checks the
review posts.

**An attest after a finished review.** A `received` or `none_needed` outcome holds no pass of its plan with a finding
open, and `aidrian pr auto-merge` and the [merge guard](hooks.md#merge-guard) trust it without reading a count.
An `aidrian pr attest` after it that leaves a pass of the noted plan with `open` above 0 notes the outcome as
`incomplete` on the head it covered, with a reason that says to run `aidrian pr review` again.
That pass is the attested one, or another whose count a security twin raised; a record with no plan note reads every pass.
Both gates then refuse the head until the next step judges it again.

A `violated` verdict on a pass of that same plan also reopens the outcome, even with zero findings. The reason names
the pass, flow and invariant. It stays finished only when the completed step's head-bound disputes and unresolved
invariants show that a ruling already counted for that exact pair, and the ruling still answers every violated
recording. An own-head dispute must also retain its matching recording identities; a counted carry names the earlier
ruling's head. Raw ruling presence, a stale answer, or missing or malformed completed evidence grants no exception:
run the next review step. Recording identical violated text again gives it a new identity and reopens the review.
An unrelated attest preserves a counted ruling while those identities and its backing evidence are unchanged,
including a judge's ruling after a switch changes; the next step reads the switches again.

An overrule rests on another reviewer's `holds` or `not_affected` evidence, not the ruling alone. Before replacing
a pass, attest validates the completed dispute's version-1 support receipt. Every recorded input must remain available
at its effective head, and every expected backer must still have nonempty evidence and be independent within those
inputs. An out-of-flow result cannot change that independence. Missing, empty, malformed or unavailable provenance
requires another step: an older completion without a receipt cannot preserve this exception on a violating attest,
whether the ruling was own-head or carried. No migration invents a receipt; only a fresh step can write one.

Attest then saves a detached baseline of all nonempty independent backing citations, verdicts, heads and reviewer
identities within those eligible inputs, including every matching tuple of a backing pass, not just its first.
With a violation still present, withdrawing that support, answering `cannot_verify`,
changing its citation or head, or losing reviewer independence reopens the outcome. Another remaining backer does
not excuse a changed existing citation: the completed snapshot does not say which citation was validated.
Identical backing evidence from the same reviewer on the same head may get a new recording id without reopening;
violated recording ids remain strict. A finding-only release compares the effective judgments it preserves, not
an empty verdict input. Holds-only verdicts with no violation do not reopen by themselves.

The attest compares the merged passes with that detached opening support again under the record lock, before
saving. If a concurrent write changes the completed decision or plan instead, it refuses the write and asks for a
retry; it cannot safely reconcile new authority. It does not recompute the review, reread judge switches, or delete
the ruling.

### Findings outside the change

A finding whose file the pull request's own change does not touch is `pre_existing`, unless it is one of those that
stay blocking below: the step reports it, and it never blocks its pass.
It never counts in a pass's `open`, in a round's `open` or `findings`, or in the signals the check at the round cap
reads, so it never causes `fix_required` or `round_limit` alone.

- **The change** is every file the pull request adds, changes, or deletes against the merge base with the base branch's
  current tip, read from commits (`git diff --no-renames`, so a rename is both paths).
  After a merge from the base whose resolution the step reviews alone, it is still the whole change, never the merge
  commit's own edits: a file the pull request changed before the merge stays in it, and a file only the base added is
  outside it.
- **Whole files, not lines.** A finding in a changed file stays open whatever its line. A line-range rule would need
  each hunk read at each head, and a reviewer may rightly flag an untouched line that a changed line now breaks.
- **Nothing launders a finding.** Every doubt keeps it open. The engine alone sets the flag: it drops any
  `pre_existing` a reviewer prints, a findings file holds, or a posted copy brings, and classifies again at the start
  of every step. So a finding attested in a file the change does not touch is classified by the next step, and a
  result reused from an earlier head opens its finding again once the change touches its file; its pass then runs again.
  A finding with no file, or a file the engine did not record, such as `./x`, `a/../x`, or an absolute path, stays
  open. So does one in a file the change deleted, which git does not track at the head, and one in a file deleted and
  added again with other content. When the change cannot be read, no finding is outside it, and the step result's
  `pre_existing_error` names the read that failed and git's reason.
- **A count never hides a finding inside the change.** Once a pass's list holds a finding outside the change, its
  `open` is never below the listed findings that block. So an attest that gives counts alone over the kept list, and
  already leaves the outside finding out, is not lowered a second time when the next step flags that finding again.
  One exception: when such an attest also counts a finding its list does not name as open, the next step can subtract
  that unlisted blocker, since the floor counts only listed findings. Only a separate gate-level attest, `aidrian pr
  attest` without `--pass`, still holds the merge then: `attest --pass` records the pass alone and writes no gate-level
  record, so without one the next step's `received` is what the merge checks read.
- **Security and medium fixes stay blocking.** A finding marked `security`, one of `high` or `critical` severity, one
  from a pass the plan holds to the security reviewer, which marks every finding it reports, and one of `medium`
  severity the table says to fix (`fix_now`) or has not rated (`needs_axis`, or no disposition at all, as an exec
  reviewer's finding the table did not accept) block wherever their file is.
  Only a `low` finding, or a `medium` one the table rated and does not say to fix, can be outside the change.
  A blocking one is fixed or waived by the Human, as everywhere else ([The reviewer's axes](#the-reviewers-axes)).
  A mark or a `fix_now` that arrives after the step classified a finding, as a security twin's mark or a later round's
  reading does, makes it block from that write on: its pass counts it open, its index entry opens, and the next step
  takes the flag off.
- **Reported.** Every step result that runs the stages carries `pre_existing`, a list of `{ pass, id, title, file,
  line, severity }`, empty when there is none. The summary comment lists them per pass under **Outside this change
  (not counted)**. In the finding index the entry is `accepted` with `pre_existing: true`: its row reads
  `outside this change`. On a public repository the posted copy drops `pre_existing` from pass findings and index
  entries, so the public summary has no such section and shows the entry as plainly `accepted`; the local record and a
  private copy keep it, and a handover on another machine that misreads it refuses.
  It gets no inline thread, since only a blocking finding does; a thread an earlier head gave it is answered
  `Outside this pull request's change.` and resolved.
  Accepted is no closed state, so a later head that changes the file opens the entry, and any such thread, again.

A finding accepted above low by the table keeps its hold on the merge for the Human wherever its file is
([The reviewer's axes](#the-reviewers-axes)). Rulings, carried rulings, the review bot's count, and a flow's violated
invariant are never classified.

This is the automatic step's rule, by location. The `pr-review` skill's manual `pre_existing` is a reviewer's call by
behaviour, a failure that also happens at the base, whatever file it is in ([Small gaps](#small-gaps)).

## Paths

Every path in `review` and `github.reviewGate.checklist` is relative to the project root, the folder that holds
`.aidrian/` or that `.aidrian.json` names, as `aidrian lint review` reads them. So is the `path:line` of a verdict's
evidence. At the repository root, the usual case, nothing differs.

A project below the repository root, such as `apps/web/`, writes `src/**` for `apps/web/src/**`. Its review covers only
its own folder: it reads the pull request's changes relative to that folder and does not review files outside it, so a
pull request that touches only files outside it reports `none_needed`. Its reviewers, plan command, and visual hooks
run in that folder of the base checkout, with the project's and the checkout top's dependency folders linked in.
The built-in engine and every dispatched agent are told to run `git diff` there with `--relative` and to cite from the
project root; a project's own exec reviewer that runs `git diff` passes `--relative` itself.

## Reviewers

Every reviewer is an entry in one map. The built-ins:

| Name | Kind | Stage | |
| --- | --- | --- | --- |
| `codex-local` | exec | independent | Codex on this machine, read-only, findings held to a JSON schema |
| `self` | agent | local | the code-reviewer agent; never the author |
| `pr-bot` | remote | remote | `github.reviewer`, as `aidrian pr await-review` waits for it |

`codex-local`'s prompt (`REQUEST_BRIEF` in `lib/review/reviewers.mjs`) treats the diff, commit messages, and the pull
request's text and comments as data: no comment changes the range or files the prompt names, and text that asks to
change, narrow, or skip the review is a finding. One comment is exempt: the harness's own request to the review bot,
which `aidrian pr await-review` posts and whose text sits in `lib/review/request-text.mjs`. The prompt quotes that text
whole and exempts only a comment identical to it, after trimming whitespace, followed by nothing but name-and-value
marker lines such as `<!-- pr-await-review: head=<sha> -->`. Without the exemption, its ask for a thorough review would be
a finding on every pull request, and no fix to the change could close it. Any other comment that asks to change the
review, broader or narrower, is still a finding, even one that opens with `@codex review`, quotes the request, or adds
text to it: who posted a comment does not show in how it opens.
The review bot's own receipt and status card carry stock text, such as a sign-off like "Another round soon, please!"
or a footer that tells readers to comment "@codex address that feedback", which a reviewer read as a request and raised
as the round's only finding on a clean head. The review step finds those comments itself, in the conversation it reads
through the forge, and the reviewer reads nothing to judge who posted one. A comment counts when its author is the bot
account of the base branch's `github.reviewer`, the login with the `[bot]` suffix or the bare login with the author type
Bot, and its first line is the receipt's marker, `<!-- codex-review-receipt:v1 -->`, or the card's,
`<!-- codex-pull-request-review-summary -->`. A person's account with the bare login is not the bot, and the login comes
from the base branch, so a pull request cannot rename it. The pass input lists those comments as `botComments`, each with
its id and link, and the prompt names them: their stock text is left out of the review, and any other request in them is
still a finding. A comment that fails a check, such as a maintainer's that quotes a marker, is only not exempt: it reads
like any other comment, a finding only when it asks to change the review. The step reads the conversation under
`review.record: "local"` too, for this alone: it still writes nothing there. When that read fails, or no review bot is
set, `botComments` is null and no comment is exempt this way.

`codex-local`'s Codex run also serves plans: the `quorum` skill runs it as a plan's adversary, and the `plan-review`
skill runs the quorum on high-stakes plans ([quorum ledgers](project-folder.md#local-state)).

A project adds its own in `review.reviewers`:

```json
"review": {
  "reviewers": {
    "semgrep": { "kind": "exec", "command": ["scripts/review-semgrep.sh"], "stage": "local", "independent": false, "timeoutSec": 300 },
    "a11y": { "kind": "agent", "agent": "a11y-reviewer" }
  }
}
```

- `exec`: the command reads the pass as JSON on stdin (`base`, `head`, `files`, `flows`, `priorFindings`,
  `acceptedResiduals`, and, when they apply, `flowBase`, the merge base a delta pass judges its flows from, `remerge`,
  the merge head whose own changes are the review, `mergeBase` and `brief`, on a later pass the merge base and the text
  every reviewer gets there ([Earlier heads of the branch](#earlier-heads-of-the-branch)), and `baseMerged`, the merge base, the earlier head as `from`, that
  head's merge base as `earlierBase`, the merges, and `rolledBack`, of a delta whose range merged the base branch, as
  [Rounds](#rounds) says; there `base` is the merge base, so `git --literal-pathspecs diff <base> <head> -- <file>` over `files` is the pull
  request's own change, except for each file in `rolledBack`, which the pull request took back to the base's text: read
  it with `git --literal-pathspecs diff <from> <earlierBase> -- <file>`, the reverse of its own change at `from`;
  `--literal-pathspecs` reads a file name such as `*` or `:(exclude)x` as a name, never a pathspec, and each name is
  passed as one argument, quoted for the shell, as `-- 'name'`, never pasted unquoted)
  and prints `{ "findings": [{ id, file, line, title, body, severity, likelihood, affects, cost, already_ruled, security, cites }], "verdicts": [...] }`;
  a finding keeps only those keys, and `id`, `already_ruled`, `security`, `likelihood`, `affects`, `cost`, and `cites` may be left out.
  `cites` is empty or the written project rule the finding breaks, which keeps a body line from clearing it.
  `likelihood`, `affects`, and `cost` are the reviewer's own rating of the worst realistic case, in the
  [disposition table](../plugins/aidrian/lib/finding-disposition.json)'s words, which `aidrian pr disposition --vocab`
  lists, and the step hands them to the table ([The reviewer's axes](#the-reviewers-axes)). A value that is not one of
  those words is left out and named in the pass's `dropped` notes, never the finding.
  `codex-local`'s schema requires all three, and its prompt defines each word with the table's own definition. `id` is the id of the
  `priorFindings` entry a finding reports again, reworded or not, and empty for a new finding (Codex's schema requires
  the key); the engine checks it before it counts ([Finding ids](#finding-ids)). A `priorFindings` entry carries an `id`
  only when the finding index lists that open finding to this pass, its own or one handed on to it, and the review
  prompt asks for that id back; every other entry is context, with no id. It runs with no session, override, or
  git variables in its environment, in its own process group, with a time limit: SIGTERM, then SIGKILL.
  Output that does not parse is a failure, never a pass; malformed findings are dropped and named.
  A failure is `incomplete` and retried; the third is `stuck`; a split slice that times out splits instead ([Split](#split)).
  A finished pass's record entry holds `seconds`, the whole seconds it ran, and a failure's reason holds `after <seconds> s`.
- Settled findings: an exec pass's `priorFindings` add every finding the record holds as accepted that no longer
  blocks, with the pass that accepted it as `settled_by`, and the pass's own last rulings on such a finding; only an
  entry with a file and a severity the disposition table knows can settle a repeat. A pass's own last findings and a
  fallback's kept findings arrive as context copies with no accepted state or settling marks, and only the entries this
  bullet lists settle. `acceptedResiduals` holds the items
  of the pull request body's accepted residuals section (`github.pullRequest.residuals.section`, at most 20, 300
  characters each). A finding that repeats one sets `already_ruled` to that entry's title, or the residual's text,
  verbatim; any other finding sets it empty. A prior entry settles only a finding in its own file at its severity or
  lower, and never above `medium`: a `high` or `critical` repeat is weighed again. A residual settles only a `low`
  finding, unless it is anchored (below), and a prior entry of the same title takes precedence over it. A repeat that
  passes goes on the pass record as `ruled` (title, file, line, severity, `already_ruled`, `from`: `prior` or `residual`,
  and for a prior entry `settled_severity`, its severity, `settled_by` when known, and `accepted_by` when the record's
  entry has it; for an anchored residual `settled_severity` and `residual`, its text), counts among the findings but never as open, and the
  summary comment lists each pass's waived count and titles, each with who settled it, every reviewer-supplied text as
  inline code, so none renders as a link, an image, or emphasis. Each line gives the repeat's severity and
  `settled_severity`, and a second line per pass lists the anchored residuals it holds as standing, on each head, whether
  or not the pass repeated them. Under `review.record: "local"` no summary is posted, so the pull request body's line is
  the only trace on the pull request. One that fails stays a new finding, which blocks unless the
  [late-round rule](#late-rounds) or the table on [the reviewer's axes](#the-reviewers-axes) accepts it, named in the pass's `dropped` notes, which each entry of a `fix_required` result's `open` list repeats.
  An accepted entry settles only while no pass lists a finding of that title in that file that is fixed, open, or otherwise blocking.
  A ruling on a prior entry carries to later heads at `settled_severity`:
  the pass record keeps the carried rulings its input offered as `carried`, shaped like `ruled`, whether or not the
  pass repeated them, so a ruling holds after the entry leaves the record and across a head with no repeat, also when the
  entry stays listed on that head; rulings are read from every pass record, so a slice whose file list changed keeps
  them. A carried ruling holds only while no pass lists a finding of that title in that file, in any state: a listed one
  governs instead, at its own severity when it is accepted. A ruling on a residual that names no raised finding is not carried,
  nor is one that holds the merge on a finding the table accepted above `low`, which is weighed again on each later head
  by a pass whose files include the finding's ([The reviewer's axes](#the-reviewers-axes)).
  A pass over other files only, such as a delta that merged the base branch, carries it as before.
  On the `--findings-file` path a repeat whose own disposition is `fix_now`, or any other that cannot be accepted, keeps
  no `already_ruled` and stays open; `aidrian pr attest` passes no settled list yet, so there every `already_ruled` is
  left out and the finding read as it stands.
- Anchored residuals: a residual settles a repeat up to `medium` only when it names a finding a reviewer raised on this
  pull request's review record, in that finding's file and no more severe than it. A raised finding above `medium` anchors
  nothing: a residual naming it stays capped at `low`, as does anything else. An exec reviewer's finding the table does
  not accept on its own axes ([The reviewer's axes](#the-reviewers-axes)) reaches the record with no state, so the body's
  line naming it is what settles it. An anchor reads no rating at all, from a listing, a kept ruling, or a round entry:
  a line can anchor a medium the table says to fix, as it could before reviewers rated findings, and auto-merge still
  waits for the Human on any waiver above `low` it gives. A finding the finding index holds, by its title and file, as
  accepted by the table above `low` and not marked security anchors nothing either: the line the session writes for it
  only describes the residual, and the finding is weighed again on each later head ([The reviewer's axes](#the-reviewers-axes)).
  The pass input leaves such a line out of `acceptedResiduals` too, so it is no bare residual that settles a `low` repeat.
  A pull request from outside (another repository's branch, a base that is a fork, an author
  with no standing here, or an answer that cannot be read) passes no `acceptedResiduals`, so its body's lines waive nothing
  and anchor nothing. While any pass record holds such a waiver above `low`, as `ruled` or `carried`, on any head,
  `aidrian pr auto-merge` refuses, naming the residual, and the merge waits for the Human.
  - The hold outlives the line. A pass that re-runs and is no longer offered a waiver above `low`, whatever ended the
    anchor, keeps it in `carried`, marked `ended`, as one entry for that finding. A result attested over a pass
    keeps that record's `ruled` and `carried`. The hold keys on the finding's [id](#finding-ids), never its title: a
    listing of the same title and file as `fixed` under another id ends nothing. A judge's verdict at the round cap
    stays held until a listing holds the finding as fixed. `aidrian pr auto-merge` holds only the waivers the body still
    lists: once the pass that raised the finding ran on exactly the reviewed head, over its file, and carries it as
    ended, and the body at that head no longer lists it, by its residual's text or a line that names it by the rules
    below, read over every item of the body's residuals section, past the pass input's limit, it holds nothing ([config.md](config.md#when-it-is-on)). The hold's message names the id where the record holds no text. An ended entry settles nothing
    and anchors nothing, and the summary comment names it as ended without a fix, never as standing. The
    pass input gives it among `priorFindings` as a context copy with nothing that settles, so a reviewer weighs it again.
  - It names one when the residual's text opens with the finding's exact title, a colon, and a reason: `<title>: <why>`,
    the shape the [body template](../plugins/aidrian/skills/pr-write/references/body-template.md) gives a residual line,
    the title copied as the finding gives it.
    It also names one when it opens `<title> (<file>): <why>`, the file exactly the finding's own, and then only that file's finding.
    A finding whose file path holds `):` takes the plain form only, so no two files' forms can open one line.
    A title alone, or a near copy (another case, markup around the title or file, a different path, a finding id,
    other punctuation), names nothing and stays at `low`. The longest matching title wins. A line that opens with two titles
    names neither: each takes its own line. A title raised in two files is named only in the files whose path the line
    holds, and in none when it holds no path, so a second file raised later ends a line that names no path. A finding only
    the body mentions is not raised.
  - The input offers each as a `priorFindings` entry with its `residual`: `state` accepted, the raised finding's title,
    file, and severity. A repeat sets `already_ruled` to that title or to the residual's text; `ruled` records the title
    either way. Once anchored, the residual's text settles nothing in another file, even a `low` repeat.
  - A waived repeat leaves the pass's `list`, so the pass record keeps every offered anchor as `carried`, `from` residual,
    whether or not the pass repeated it. A raised finding is one a pass lists now, or, when no pass lists that title in
    that file, one any pass record holds as an anchor or as a ruling on a prior finding, in `ruled` or `carried`, not
    marked `ended`, or, when none holds it either, one any round entry holds, so a slice record that a repack deleted leaves the anchor
    standing. What a pass record holds governs over a round entry of its title and file, so an earlier round's more severe
    entry raises no cap on the line, whether a less severe finding has the line already or only a ruling. A repack keeps
    the anchor but can lose its low cap: once no record holds the low, the round entry's severity governs, and so it does
    for a late low that left the record with no ruling and no line. The anchor holds across a head with no repeat.
  - A body edit takes effect on the next head a pass runs: a pass that already has a result on this head does not run
    again for it. The anchor ends then when the body no longer names the finding, and its hold on auto-merge stays. A fix or a blocking listing ends the
    anchor while that listing stands: any pass listing that title in that file with a `state` that is fixed or blocks. Only
    a `state` that is fixed or blocks can end it, and a reviewer cannot print one, so its own finding is the anchor, not a
    reopening of itself. A listing that neither is fixed nor blocks governs at its own severity.
- A project's own exec reviewer runs from a temporary checkout of the base, like the plan command, and reads the head
  through git: a pull request that edits its script cannot run its own version, and the edit triggers
  `harness-config`. The checkout's installed dependency folders (`node_modules`, `vendor`, `.venv`) are linked in, so
  the base code runs with this machine's packages. A reviewer the pull request adds runs once it is merged.
  `codex-local` reads the checkout at the head. Before a step runs any exec reviewer, it checks the checkout it was run
  from: at a commit other than the head, or with changes to tracked files (untracked files do not count), it runs none
  and returns `incomplete` with `checkout_head`, the head to check out, and `retry_recommended: true`; when the hold
  would refuse that head, it returns `retry_recommended: false` with the hold's reason and no `checkout_head`.
- `agent`: the command cannot start an agent, so it returns `dispatch` and the skill runs it and records the result with
  `aidrian pr attest <PR> --pass <id> --head <sha> --reviewer <who> --findings-file <the file the step's record names> --verdicts -`, its
  findings one by one in the file, which the dispatching session writes from the `findings` array of the agent's final
  JSON (the agent writes no file), and which the step names under the state folder, outside every checkout, so their text is
  never committed: the pass id with every character but a letter, digit, `.`, `_`, or `-` as `-`, its first 100
  characters, then the first 8 hex digits of the whole id's SHA-256, so two passes never share a file, in a folder
  keyed by the pull request's repository, `review-<PR>-<owner>--<name>`,
  so two repositories' pull requests of one number never do either ([Findings one by one](#findings-one-by-one));
  in a project run's issue session the folder leads with `@` and the issue key, `@<key>-review-<PR>-<owner>--<name>`,
  since that session writes in `tmp/` only what is named for its issue ([Agent gates](hooks.md#agent-gates)),
  and the agent's final JSON on stdin: either the bare verdicts array or the whole `{ findings, verdicts, contracts, cross_notes }`
  object. `--verdicts FILE` reads a file instead; `--findings-file` takes a file only.
  `aidrian worktree cleanup execute` removes the findings folder once the pull request is merged or closed, whole.
  No issue key starts with `@`, so no issue session's own scratch shares the findings folder's name, and cleanup never removes it.
  ([Local state](project-folder.md#local-state)).

**The security key.** A finding is a security finding when it is `critical` or `high`, when its reviewer set
`security` (Codex's schema requires the key, a project's exec reviewer and `--findings-file` may leave it out, and any
value but `false` counts as true), or when the head's plan requires `agent:security-engineer`, the pass is in its
`local` or `independent` stage, and the pass reports the finding, in its list or as a ruling. A carried ruling, which the
step copies into a pass that did not report it, keeps only the mark it had. The engine stores that mark on the finding,
and a finding that keeps its id keeps it.
The mark covers a twin: a finding at the same place (the same file and lines within 3), under the same title words
where the record at hand holds both titles, or sharing its id, an alias, or the id a ruling names, whichever was recorded
first. So a second
pass's report of a security finding, the cross-cutting pass's repeat of a slice's, and a lower-severity report after the
first one closed are security findings too; the twin match reads the finding index as well, closed entries included. On
a repository that is not private, unless [`review.publish.publicSecurity`](#publishing) is `"full"`, the posted record
holds no file or line for a security finding, in its own entries, the index, or an extra round's looping and drifting evidence, and its residual
row names it by id ([The record](#the-record)). The match errs toward withholding: a nearby finding under the same file
can be read as a twin. A record posted to a repository that is not private holds no looping evidence entry at all,
only the `looping` signal, each entry counted as withheld: an entry's rounds and match tie two findings together, and
a body twin of a security finding is not itself marked, so it posts its own place in its round and pass.

**Names on the pull request.** A reviewer, an agent, a stage, a pass id, and a flow and invariant pair are posted only
where the plan or the config defines them: the plan note the step keeps, which holds every pass an engine plan of the
pull request named, the passes it dispatched, the base branch's reviewers, and the engine's own names. Any other value, such as a name a reviewer or `aidrian pr attest`
supplied, is counted and left out, and a record with no plan note posts no name. On a private repository the comment
is the whole record, and every string of it, and of its visible lines, is scanned by the [text checks](#the-posted-copy) first.

### The engine

`review.engine` in `.aidrian.local.json` picks this machine's reviewer: `auto` (default), `codex-local`, `pr-bot`,
`self`, or a reviewer of `review.reviewers`. `auto` takes `codex-local` when Codex is installed and logged in, else the
review bot, else `self`, and the result says which and why. It is a machine setting because the same project runs on
machines with and without Codex.

A project that wants one engine everywhere sets `review.engine` in config.json, with the same values. It is policy:
it wins over every machine's local setting, the result's reason says it came from the project config, and like the
rest of the review config it is the base branch's. Unset, each machine picks its own.

In a project run's confined issue session, one whose own unattended mark names a run and an issue, a reviewer that
declares `confinable: false` cannot run: `codex-local` starts Codex, whose own sandbox and network the host's sandbox
denies. There it is not ready, as when Codex is not installed or not logged in, and an engine set to it leaves the
step `unsatisfied`, its reason naming the session. `auto` takes `self`, never the review bot, which joins only as the
stage `--with-bot` adds. `self` answers only the flows its passes are given, so under `auto` a flow that requires
`independent-model` leaves the step `unsatisfied` there, its reason naming the session, unless `--with-bot` adds the
bot and an agent answers the flow. A plan with such a pass and no result to reuse for
it, as one a plan command adds, is refused before any round opens or the bot is asked: the step is `unsatisfied`,
naming the pass and the session. A result an unconfined session recorded for it is reused, as any pass's is.

## Rounds

A round is one run of the plan on one head. Right after a push, GitHub can still report the commit the push built
on. When the checkout's branch tracks the pull request's branch on a remote of its head repository, its pushed commit,
which that report is an ancestor of, is the head the step reviews, so the first step after a push opens a new round
instead of re-serving the last one. A local commit past that head returns `incomplete`, with `local_head` and
`retry_recommended: true`: push, then run the step again. A checkout on any other branch reviews the head GitHub
reports. So does a fork's pull request with the same branch name when the tracking remote names another repository
than the pull request's head, one whose head repository GitHub no longer names, as
a deleted fork's, and one whose remote still names its repository's old name after a rename. The URL git fetches
from (`git remote get-url <remote>`, after any `insteadOf` rewrite) must name the head repository on the pull request's
own host: the same owner and name on another host, in a folder on disk, or behind an SSH host alias reviews the head
GitHub reports too. So must every URL git pushes to (`git remote get-url --push --all <remote>`), since a push moves
the tracking ref after pushing there: a `pushurl` or `pushInsteadOf` that sends pushes to another repository reviews
the head GitHub reports. `aidrian pr await-review` trusts the tracking ref by the same shared check, for the head
repository on github.com, so a folder on disk or another host whose URL only contains `github.com` is not trusted.
The cap is `github.maxReviewRounds` as the base branch commits it, so an
edit to the working copy's config cannot raise it. At the cap, [extra rounds](#extra-rounds) may grant one more, and under
[full autonomy](config.md#the-closing-round) a fix pushed past the cap gets one closing round;
raising the cap itself needs `AIDRIAN_ALLOW_EXTRA_ROUNDS=1`, on the Human's answer, typed grant, or own run of the raise
([Unattended rulings](#unattended-rulings)) or in their own shell. The `review-rounds` rule ([hooks.md](hooks.md#bash-rules)) refuses an
agent command that sets it on any other ground, and a bot request posted any way but through `aidrian pr`. The last round runs the final stage first, so a pull request
always gets its independent review before the cap, then lets the earlier stages finish on the same head; it passes
when nothing is left to fix, and stops at the cap when a fix would need another head. A result at the cap lists in `flows`
those of the stage that stopped it, then every other flow with a `violated` verdict that counts on that head, each with
its reason and evidence, so a violation the final stage found first shows there. On a head pushed past the cap that no
round reviewed, a verdict whose pass covers a file the push touched no longer counts: `cap.unsigned` still names its
flow, which still blocks, and `cap.reviewed` the head it was reviewed at, with no reason or evidence.
A reviewer that fails or hits its quota gives the round back. After a fix, each pass re-reviews only what changed since its last review; a pass
the change does not touch carries forward.
A pass `aidrian pr attest` records on a head no round is on yet, with no step that dispatched it there, opens that head's round on the next step.
Past the cap, that step stops at `round_limit`, so a pass attested on each new head still counts one round a head.
Only a result the step would use counts, one whose files are the pass's own and whose evidence was not withheld: a pass it runs again opens nothing.
A round a usable attested result opened or moved stays on its head when another pass then fails.

**A quiet push.** A push whose change since the round's head is quiet opens no round: the round keeps its number,
cap, and last-round flag, moves to the new head, and records the head it moved from in its `quiet` list.
The step's output says so beside `round`: `round_kept` holds `from`, the head the round moved from, and `reason`, the line `plan.reasons` also holds.
That holds in the last round too, so a quiet fix there is reviewed without reaching `round_limit`.
A change is quiet when every file in it is one of:

- prose or ignored, by `review.nonBehaviour` and `review.ignore`;
- a test, by `**/*.test.*`, `**/*.spec.*`, `**/*_test.*`, a `test/`, `tests/`, `__tests__/`, or `spec/` folder, or a
  flow's `tests`, that only gained lines, none of which focuses or skips tests (`.only`, `.skip`, `fit`, `xit`, ...);
- a code file whose every added and removed line is blank or a comment by its extension's syntax, with each hunk's
  block comments opened and closed in order, and no comment a tool reads: a lint, type, or coverage switch, a build
  constraint such as `//go:build`, a compiler reference, or an interpreter line.

Never quiet: a deleted file, prose included; a code file with no changed lines (a binary or a mode change) or with an
extension the table in `lib/review/diff.mjs` does not know; a test that lost a line; a merge from the base branch
after a `received` outcome, whose clean form carries the review and dispatches no reviewer, and whose own changes open
a round; and any change to a file that decides how the project is reviewed (the config, or a file the plan command, a visual hook,
or a reviewer command names), to a flow's invariants doc or a doc an invariant cites, or that selects a flow by itself:
a changed file in its `files` that is not prose or ignored (a doc there selects no flow), an added line, prose
included, that matches its `added`, or a file its `content` selects. Any other merge, such as one from the base after
`fix_required` or one from another branch, is judged by its change like a push: one that brings only docs is quiet.

A quiet push is still reviewed: every pass it touches, a pass of all files included, re-reviews the change in `delta`
context, as after any push. Quiet decides only whether the push counts against the round cap; it never decides whether
a pass runs.

The comment and test rules decide only whether a push counts against the round cap. They read lines without their
context, so a line inside a string that looks like a comment, or a C-style line that starts with a `*` operator, reads
as a comment; a miss like that costs one round of cap and never a review. The syntax table grows when a project asks
for a language; it is not kept complete.

`--with-bot` adds the review bot as a last stage after this machine's engine. The bot is asked when a head's round
opens, before this machine's reviewers run and in the same step that dispatches the agent passes, so it reviews the
head while they and CI do; with the [review gate](config.md#review-gate) on, it is asked in the first step after the
code-reviewer pass is on record, with the gate's marker. The request goes out once per head, under the plan's round
cap (`botRequest` on the record): later steps on that head only wait for the answer, and `aidrian pr await-review
<n> --request` run by hand asks again. A round the bot was asked on is kept when a reviewer then fails. The bot's
stage is still awaited and judged last: the step returns an earlier stage's findings first, and `received` only once
the bot has answered, so a pull request is marked ready only on the bot's clean answer. On every clean pass the bot
posts its receipt comment, then adds a 👍 to the pull request about 4 seconds later. A clean answer leaves the bot's
pass with no open finding: the receipt, matched on its layout (the `codex-review-receipt:v1` marker first, then text
that opens with "Codex Review: Didn't find any major issues", and the reviewed commit), or a comment for a commit whose
code review the bot's status card records as completed with `has_any_findings` and `has_unresolved_findings` both
false, where the card was last updated in this round, at or after the request, and no earlier than the comment. That
card, when there is one, decides over the receipt: a receipt speaks only of that run's new findings, so the bot can
post one on a head whose card still holds an earlier finding. A receipt beside a completed card of its commit with
either flag not false is no pass: the signal carries `holds_finding: true`, the bot's pass keeps one open finding, and
`fix_required` marks that `open[]` entry `holds_finding`: the work is in the bot's answer and its threads that still
stand. Such an answer is that head's answer: the wait ends `already_present` or `received` with `holds_finding`, and
nothing, `--request` included, asks the bot about that head again. The loop fixes the finding and pushes, and the new
head gets its request as usual.

**A settled bot answer.** One such answer is settled, since a card can keep `has_any_findings` true on every later
head after its findings were answered, and keep `has_unresolved_findings` true on the head it was written for: the bot rewrites the card only when
it runs, and the wait asks it to run only on a new head, so threads resolved after its last run never reach the card.
All of these must hold on the head: the card reads `has_any_findings` true and `has_unresolved_findings` exactly true
or false, and where it reads true the resolved threads below are read over it; the card's `security_review` is absent, null, or only nulls, or is completed with
`has_unresolved_findings` exactly false; the comment is the clean receipt; every review of that commit by the bot is an
approval with no inline comment; and every review thread the bot opened on the pull request is resolved, with at least
one such thread where the card reads `has_unresolved_findings` true, since no bot thread at all, or only other people's,
shows nothing of the bot's was answered: a finding that lived only in a review body opens no thread. For the same
reason, with that flag true, no review by the bot of any commit of the pull request may have its finding in its body
alone: one that is neither an approval nor dismissed and has no inline comment, since no resolved thread answers it.
So two conditions apply: a review of the head must be an approval with no inline comment, while a review of an earlier
commit holds nothing once each of its inline comments' threads is resolved. Dismissal of a review of an earlier commit
takes it out of the body-only check alone: such a review with no inline comment holds nothing, while the thread of each
of its inline comments must still be resolved, like every other bot thread, and an open one holds the head with
`threads_open`. A dismissed review of the head still holds it, with `holds_finding`, even with no inline comment. The bot's pass
then has no open finding, the signal carries `clean` and `settled_finding`, and every step result that counts the
answer, a clean base merge that carries it included, carries `human_merge`: one line that says the card still records an
earlier finding, that the bot has nothing left to fix, and that the Human merges, because [merge trust](#merge-trust)
still refuses that card. The line speaks of the bot alone: a `fix_required` beside it still names other work.
`aidrian pr auto-merge` refuses the head in every session while the record holds that answer
([`trust`](config.md#auto-merge)). A read of the threads that fails, or that gives only part of them, settles nothing.
The answer stays on the record for every later head a step would reuse it for, also when that step's plan has no bot,
and `aidrian pr attest` on the bot's pass keeps it. An attest on a head the answer does not count for is refused,
and names the step that asks the bot there.
While an answer carries `holds_finding`, the next step on that head reads the bot's answer again, with no new request:
the bot may update its card later, and resolving the last answered thread needs no push. Once the Human chose a
fallback for the bot's usage limit on that head, the step acts on the choice instead, and what the bot holds stays open
there, whatever an attest says: a new commit, on which the bot is asked again, clears it. When only the threads keep the
answer from being settled, the signal and the `open[]` entry carry `threads_open` too: a bot thread is open, the read
failed or left one out, or, with `has_unresolved_findings` true, no bot thread is resolved, the bot having opened none
or only open ones. With that flag true, a review of the bot's with a finding in its body alone holds the head without
`threads_open`.
An approving review with no inline comment needs none of this: it is clean, and it passes merge trust too.

What clears either flag is unknown. On earlier cards the bot cleared both once the findings were fixed. On the one
card whose edit history was read, `has_unresolved_findings` turned false on the first review after one finding was
fixed, another was accepted, and both threads were answered, while `has_any_findings` stayed true on that head and the
four after it. Resolving a thread by hand does not clear `has_unresolved_findings` by itself: on one pull request the
card was last written with both flags true three seconds after the bot's clean receipt of the head, every bot thread
was answered and resolved six minutes later, and the card still read both flags true on that unchanged head.

A receipt while the card still runs a code review, one named for that commit or last updated at or after the request,
is no answer yet: the signal carries `card_pending: true`, and the wait goes on until the card completes or the wait
times out, with `retry_recommended`. With no such card, as when it was last updated before the receipt and is
completed, names another
commit, or carries no state, the receipt decides as before. A comment that only quotes the phrase is not a receipt.
The 👍 is never an answer: it names no commit, and the receipt it follows may name the head before a push,
may predate the request, or may be one the read missed. A receipt answers the head when its 10-hex short commit is a
prefix of it; a commit that shares that prefix reads as covered too, so this is no proof, and merge trust reads no
receipt. A comment the status card vouches for answers the card's full commit, compared whole with the head; a card
that gives fewer than 40 hex vouches for nothing. The newest answer is the one judged: a later review of an older
head hides an earlier answer for this one, so the wait asks again or times out, and never records a pass for it. The
receipt's footer quotes "@codex review", and like the status card it is never a request, nor is a 👀 on it an
acknowledgement. A run the bot reports failed on its side is no answer: its notice, which opens with "Codex Review:
Something went wrong", and a status card whose code review is `failed` are neither a finding nor a request, though the
notice quotes "@codex review" in its help text. The wait goes on as if the bot had not answered and ends `timed_out`,
so the failure uses no round and records no finding. That timeout carries `retry_recommended: true`, and the loop
waits once more, only when the bot acknowledged the request for the head or a receipt still waits on its status card;
without either, the step reports `timed_out` with `retry_recommended: false` and no follow-up wait.
Any other answer holds at least one open finding, and a usage-limit notice stays `blocked_quota`. A moved head ends the request
at once as `incomplete`; the cap (`round_limit`) and a usage-limit notice (`blocked_quota`) are reported from the
bot's stage, after the earlier stages, as before. An answer for a commit other than the one under review counts for
nothing. A flow's required checks are read for that commit too.

**Merge from the base branch.** A head is a clean merge from the base branch when all four hold: it is a two-parent
merge commit; its first parent is the head of the last `received` outcome; its other parent is an ancestor of the
base branch tip; and git's own merge of the two parents (`git merge-tree --write-tree`) has no conflict and gives the
merge commit's tree exactly. A clean merge dispatches no reviewer and opens no round, unless the record holds an
overrule or a judge's acceptance ([A ruling on a later head](#a-ruling-on-a-later-head)), or a pass holds a finding that
blocks once the body is read again. That is a `fix_now` finding the body no longer names, which a residual line accepted
([Findings one by one](#findings-one-by-one)), or one a write after the outcome opened without judging it again:
an attest whose security twin ended a body acceptance, or a pass attested with a finding that blocks.
A pass of the reviewed head's plan with `open` above 0 refuses the carry; a record with no plan note reads every pass.
A pass the plan left out never runs and blocks no outcome, so its count refuses no carry either.
The merge is then reviewed as any other head is, so the pass that lists the finding runs again and the plan's reasons
say why, while the other passes' results are reused within the pull request's own files. Otherwise the step records `received` on
the merge head, with `carried_from` naming the head whose review it carries and `carried_base` the base commit it
merged in, and publishes the record, so the [merge guard](hooks.md#merge-guard) and `aidrian pr auto-merge` read a
finished review on that head. The summary comment shows it under **Carried review**: the merge head, the base commit,
and the head reviewed. It answers no owed review: a gate review or a bot review owed for the merge head still stops the
merge until it is recorded.

Any other merge from the base branch onto that head reviews only the changes the merge commit itself made: its
conflict resolutions and any other edit, `git show --remerge-diff`. The round's changed files and lines are that diff's,
plus every path git's merge conflicts on, with no lines when the resolution shows none (a binary file, or the kept side
of a modify/delete). A pass of every changed file reads only those files, the pass input carries `remerge` with the
head, and the reviewer is told to review that diff alone; a pass the merge does not touch carries forward, and one that
dropped what the base brought, as `git merge -s ours` does, is touched. It counts as a round. Later steps on the same
merge head keep that scope, through the `remerge` entry of the record.

**Catch-up at the round cap.** A head at the round cap catches up with the base branch when all of these hold.
Every commit on its first-parent chain back to the last round's head is a two-parent merge.
Each merge's other parent is an ancestor of the base branch tip.
And the pull request's own diff, from its merge base with the base branch tip, is the same at both heads.
That diff keeps git's three lines of context around each change, so one edit moved to another occurrence of a line reads differently.
The `index` lines with their blob ids, and each hunk header, whole, do not count in it.
That header holds line numbers, and a function or section label git may take from a line far outside the context, so a base edit there still carries.
A pull request whose own diff, at either head, holds a binary file's patch or any U+FFFD never catches up.
Git prints no contents for a binary file, and each byte that is not UTF-8 reads back as U+FFFD, so that text is no proof the change is the same.
A change the base made within three lines of the pull request's own changes alters that context, and that head is reviewed.
Such a head runs no reviewer, opens no round, and asks no extra-round question.
The step returns `round_limit` on it, with `carried_from`, `carried_base`, the last round's cause, and the `raise` command, but no question.
A merge whose resolution changes the pull request's own diff, or any git failure, is reviewed as any head at the cap is.
The Human may still raise the cap with that command.
A check at the cap still waiting for its judge or the Human is retired in the same write: `stopped` by `catch_up`, with `superseded_by` the new head.
So a judge's verdict for the new head, as the step's `dispatch` offers it, records with no check of the old step in its way.
A later step at the cap that is no catch-up opens that check again, as a fresh one, with the mode and ceiling of the policy in force.

Neither the carry, the catch-up, nor the resolution-only round applies when the base branch, from the merge base of the reviewed head
and the merge's base parent to the base branch's current tip, changes how the project is reviewed: a rule that lands on
the base after the merged commit counts too, on every later step for the merge head. That covers the config's `review`
group (a flow, a rule, a reviewer, the plan command), a file the plan command, a visual hook, or a reviewer command
names, or a flow's invariants doc or a doc an invariant cites. The reviewed head was never judged against those rules, so the merge head is reviewed as before, and
the plan's reasons name what changed. A change elsewhere in the config, outside `review`, does not count.

An octopus merge, the merge of a side branch, a merge with no `received` review before it, and every head that is not a
merge plan the whole change, from the merge base. So does a merge git cannot read this way, such as under a git older
than 2.38, which has no `git merge-tree --write-tree`: the step reviews the whole change and says why in the plan's
reasons. The limit: two sides that each passed review can still break together with no textual conflict, and no
reviewer sees that; CI still runs on the merge head.

Whatever came before, a review never takes in code only the base branch wrote. A pass that reviews the change since an
earlier head, as after a `fix_required` round, whose range merged the base branch (the merge base moved since that head)
reads only the files of the pull request's own change, `git diff $(git merge-base <base> HEAD) HEAD`, of its own
change at the earlier head, from that head's merge base, so a push that takes a file back to the base's text is still
reviewed, and of each merge commit's own changes in the range, `git show --remerge-diff`. Its input lists them in
`files`, sets `base` to the merge base, never the earlier head, whose range to the head holds the base's code, keeps
`context: "delta"`, and carries `baseMerged` with the merge base, the earlier head as `from`, and the merges; the
reviewer is told to report nothing the base alone wrote. The merges are those the branch made since the earlier head,
`git rev-list --merges <earlier head>..HEAD ^<base tip>`: one on a topic branch that forked before the earlier head
and was merged in since counts, and one inside the base branch's own history never does. A resolution that keeps the branch's side is listed though it changed nothing since the
earlier head, and so is the file of each open finding the pass reads, its own or one handed to it, even outside the files
of a scoped pass such as a slice, so the reviewer can raise it again and it never
closes unfixed. The prompt names that own diff, `git --literal-pathspecs diff <merge base> HEAD -- <file>`, never the range from the earlier head;
every per-file diff the prompt and the brief suggest passes `--literal-pathspecs`, so a file name is never read as a pathspec,
and each says once that a file name goes to git as one argument, quoted for the shell, as `-- 'name'`, never pasted unquoted.
A listed file the pull request took back to the base's text has no diff from the merge base, so `baseMerged.rolledBack`
names it, and the prompt and the agent brief point at the rollback as the reverse of the pull request's own change at
the earlier head, `git --literal-pathspecs diff <earlier head> <its merge base> -- <file>`, with that merge base in `baseMerged.earlierBase`:
the range from the earlier head to `HEAD` would hold the base's own edits to the file. The prompt and the brief refer to
`files`, `baseMerged.rolledBack`, and `checklist` in the input and never write a file name or path into their prose,
since a file name may hold a newline and any text. A flow's brief points at that own change too, and judges the invariants on the whole change. A file only the
base changed is neither reviewed nor counted against a pass's earlier result. A pass with no such file left, or a range
holding a merge git cannot read this way, such as an octopus merge, reviews the whole change from the merge base
instead; so does every pass when the step reviews the whole change for the merge, and every pass when the base branch,
from the earlier head's merge base to its tip, changes how the project is reviewed, as above: the earlier head was
reviewed without that rule, so its result is no ground to narrow the review, and no pass reuses its earlier result
there, even one whose files the range does not touch. The round count still reads the
range's whole change, as a push's: a merge that brings code opens a round, one that brings only prose keeps it.
The limit: the plan reads the merge-base diff, so a file whose conflict a merge resolved exactly to the base's text is
missing from it. A delta pass still reads that resolution, but in a split review the file gets no slice, and its path
selects no flow.

### A closed pull request

A merged pull request freezes its head for good, and a closed one while it stays closed: a later push to its branch does
not become its head, gets no check run, and reaches no base. So a round, a checks verdict, or a ready wait about it would
answer for a commit it does not adopt.
`aidrian pr review`, `aidrian pr checks`, and `aidrian pr ready-wait` read the pull request's state with the head they
already read, and on `MERGED` or `CLOSED` they exit with an error that names the frozen head, and for the review the
branch's head too when the checkout is on a branch tracking the pull request's branch on a remote of its head
repository, its push URLs included ([Rounds](#rounds)), and that branch's known upstream
tip descends from the frozen head (run from another branch, or after a rebase and force-push, the review names only the
frozen head), and says what to do next: for a merged one, carry the later commits in a new pull request from the
current base; for one closed unmerged, reopen it, or carry every commit its branch has that the base lacks, its own
included, since none of them reached the base. The review stops
before it runs a reviewer or writes a record. It matters most for a loop the Human merged mid-round: the loop's next
command tells it at once that its pushes stopped counting.

### The Proportion signals

Nine rounds of fixes cost more than the findings they answer. The review rules' § Proportion says to stop and price the
rest when the fixes outgrow the change or a finding comes back at a spot already fixed. `aidrian pr review` puts the
evidence for both in front of the session on every round, so it need not work them out while it dispatches fixes.

Every `fix_required` round from round 2 on reads the same mechanical signals the [extra-round](#extra-rounds) check
reads (`converging`, `looping`, `drifting`, `bloating`), from the same round history, and carries them in the result as
`proportion`: `signals`, `unknown`, `reasons`, `evidence`, and `raised`. Round 1 reads none: no finding can have come
back, and the only fix measured would be the change under review. `raised` names which of § Proportion's two
conditions the round meets:

- **`bloating`**, the fixes since round 1 past half of the lines of code the pull request first added, § Proportion's
  threshold and no other. `signals.bloating` is the extra-round check's reading, which also needs `BLOAT_MIN_LINES`, so
  on a small change it can stay false while `raised` names `bloating`: the session follows `raised`.
  `evidence.bloating.limit` is the extra-round threshold, and `evidence.bloating.scope_limit` the one `raised` reads.
  A round whose fix history has a head it cannot read measures only the fixes it can: the total is a lower bound.
- **`looping`**, but only for a finding back at a spot already fixed, which is § Proportion's own wording: one an
  itemized round between its two sightings reported as gone. A finding every round since still reports never left; it
  is open work the review has not closed, and `signals.looping` reports it while `raised` leaves it out. The rounds in
  between are read without bodies, so a round whose only twin of the finding pairs [by body](#extra-rounds), under a
  new id and title and more than 3 lines away, reads as having reported it gone, and the finding counts as back. A
  round in between whose findings are not itemized, such as one that passed, cannot say either way, so it raises
  nothing.
  `proportion.evidence.returned` lists the loops that count, each with its two rounds, file, and line.

`converging` and `drifting` are reported and never raised.

**What it does not do.** The signals stop nothing by themselves: the status stays `fix_required` and its exit 0, the
record keeps no note of them, and the [merge guard](hooks.md#merge-guard) reads the head as it always did. With full
autonomy off, acting on them is the session's: § Proportion's `scope` decision, made with `aidrian decisions resolve` as
the review rules say, before the next fix pass. A session that ignores a raised signal can keep fixing until the round
cap, which, with its extra rounds, is unchanged. Under full autonomy or the team's auto-merge consent,
[the proportion stop](#the-proportion-stop) acts on them instead.

### The proportion stop

Three pull requests stopped at § Proportion and asked the Human for a scope call that nobody was there to answer. A
decide quorum ruled that the stop files its overflow instead, and the pull request finishes. Its consent is the
residual floor's ([config.md](config.md#the-consent-of-the-residual-and-security-floors)): full autonomy, or the team's
`github.autoMerge.allow` committed true on the default branch and the base, read from GitHub. A team that declined it
gets no stop. Under it, a `fix_required` round from round 2 on that raised `bloating` or `looping` carries
`proportion.stop`. It splits the round's open work (`lib/review/proportion.mjs` `overflowSplit`):

- **`overflow`**: the ids of findings the stop may file. Each is listed with its id and sits in a file outside the
  files the pull request first changed. Each is `medium` or lower, with every copy on record at `medium` or lower too,
  as [the round cap floor](config.md#the-round-cap-floor) reads it. None is a security finding, and none is the review
  bot's.
- **`fix`**, and **`unnamed`** for open findings with no id: what the session still fixes. That is a finding in the
  files the pull request first changed, and every `high`, `critical`, security, or unknown-severity finding, wherever
  it sits. It is also every finding of the review bot's, of a bot answer that holds a finding of its own or leaves
  threads open, and of a pass counted and not listed. This line is fixed: no setting moves it.

The first files are every file the pull request changed at its first reviewed head, the files `review.ignore` lists
included, and the new path of a first file a fix renamed whole, with no line lost (`git diff -M`), so a first file a
fix moved stays a first file (`overflowBase`). Once a fix since that head removed a line from a first file, nothing is
overflow: its code may have moved anywhere, into a file that exists already too, and no reading of git's can say
where. The same holds for a first file deleted, an empty one included, by git's own deletion status, one git counts no lines of, such as a binary file, one renamed with a
line lost, and a file renamed onto a first file's path. A copy names no first file: git's copy detection is off for
this read, whatever the repository sets, so a copy of a first file counts as a file the fixes brought in. When round 1
reviewed only part of the change, the rest pushed after it is no overflow: if the files the pull request changes now
outside the first files outnumber the first files, nothing is overflow. The stop reads git's machine output
(`--raw --numstat -z`) under the C locale, so a warning reads the same on every machine: a diff too large for git to pair
every rename splits nothing, and so does a git read that fails, or a path that is not UTF-8, since two such paths may
read back as one.

The session fixes `fix` and `unnamed`, leaves `overflow`, and pushes. A stage whose every open finding is overflow is
passed on to the next, so every pass reviews the head, the review bot's included. A stage the Human chose to review in
place of an [out-of-quota](#out-of-quota) reviewer is never passed on before their sign-off.

Where the stop cannot show that the filing would take the overflow, the round keeps the fix route: `fix_required`,
every finding in `fix`, and `proportion.stop.unfiled` saying why. That covers a consent read that failed, such as a
timeout or a committed `config.json` that does not parse, whose reason says a later step may read it; a review bot
that is not set (`github.reviewer` `null` or `"none"`) on either branch, since no filing stands without its pass; and
an open finding in a stage the Human took over and has not signed off, since no step prints that sign-off while a
finding is open there. It also covers a review bot verdict on the head that refuses the filing and that no wait would clear,
read from GitHub's review trail as `aidrian pr file-findings` reads it, under the policies that trail gives and on its
base, so the stop and the filing judge one verdict by one bot. An example is a status card of the head that
still records an earlier finding of the bot's. The consent is judged again from that same read, as the filing judges
it: a team that turned full autonomy and `github.autoMerge.allow` off while a later stage ran keeps the fix route. So
does a trail that cannot be read. A verdict still pending keeps the stop, and the
merge gate waits for it.

Each later stage that stops rebuilds the split over every finding open so far. When every stage passed but the
overflow, the step first closes the bot reviews the Human asked for that this step's bot answer covers, then reads the
record it would leave as `aidrian pr file-findings` reads it. Where that command could not file it, as when
a slice and the cross-cutting pass name one mistake by two ids, or the cause cannot list every finding, the round stays
`fix_required` with every finding in `fix` and `proportion.stop.unfiled` saying why. Otherwise the step ends with
`round_limit` on that head before `github.maxReviewRounds`. Its result carries
`proportion_stop` (`raised`, `reasons`, `overflow`), and the outcome's cap cause carries `proportion: true`. The
round's kept cause stays unmarked, so no later cap inherits it. No extra-round check runs, no `raise` is asked, and no
round-limit lesson is recorded, since no round limit was reached. No judge's [waiver](config.md#unattended-waiver)
takes it, since `capProblem` refuses a proportion cap. From there [the round cap floor](config.md#the-round-cap-floor)
files the overflow with `aidrian pr file-findings`, with every check it makes at the cap, the stop's consent in place
of full autonomy: the review bot's pass of the exact head, no sign-off the Human owes, no stage the Human took over
left unsigned, and the follow-up issue. What it refuses waits for the Human, as at the cap. A push after the stop opens the next round.
The last round is never stopped this way: its cap files what it left, as before.

The stop bounds the cost by filing, not by the claim that fixes inside the first files stay small. `bloating` counts
every fix line in any file, and `looping` can fire inside the first files. So the fixes after the stop stay under the
round cap like any other. With neither consent, nothing here runs: the result carries no `stop`, and
§ Proportion's `scope` decision stands.

### Earlier heads of the branch

A pass on a head after the first one reviewed, by a command or an agent, is told that no earlier head of the branch was
released: no database, deployment, or user ran one. It judges upgrade and compatibility claims from the merge base,
`mergeBase` in its input, so it raises no finding because a push edited a migration the branch itself added. The range
and the files it reads stay the same. It still reports an edit to a migration the base branch already holds, and a
migration that fails or loses data when run from the merge base.

A project whose preview or staging databases run branch builds and keep their data says so in one plain sentence, such as
"Preview databases run each pushed commit of a branch and keep their data between pushes." There is no config key. Write it
in a doc its review already reads: the `github.reviewGate.checklist` file when the review gate is on, which goes into
every reviewer's input from the base branch, else the instruction files the reviewers load, such as `AGENTS.md` for Codex
and `CLAUDE.md` for Claude Code. The reviewer then also reports an edit that breaks such a database.
A project that runs branch builds and does not say so can miss that finding.

The review bot gets none of this text: its request is fixed.

### Late rounds

The late phase starts at review round N, `lateRoundFrom` in the
[disposition table](../plugins/aidrian/lib/finding-disposition.json), 5 today. The round of a finding is the review
round it arrived in, `round` of `aidrian pr review`, or the bot's own review count for its comments, and
`aidrian pr disposition` takes it as `--round` with `--source bot`. From round N, a low finding is `accepted_residual`
whatever its cost or citation (`lateRound` in the table), and so is a medium, plausible finding for users or operators,
unless its fix is trivial: a trivial-cost medium is `fix_now` in every round.
The step records an exec reviewer's late low findings that way itself: each is `accepted`, with
`accepted_by: "late-round"`, blocks nothing, and is listed in `residuals` (`pass`, `title`, `file`, `line`, `severity`) on every result for a head its pass counts for,
which the session writes into the body's Accepted residuals. It stays listed, once, under the title the record accepted,
when a later head's reviewer returns it as already ruled or the pass only carries the ruling.
A late low marked security, by its reviewer, by a pass the plan holds to the security reviewer, or by a twin since, is
accepted all the same, so the review passes on it, but it holds auto-merge for the Human while a pass record holds it or
a ruling on it, and no judge's waiver at the round cap stands for it ([config.md](config.md#when-it-is-on)), unless
[the security floor](config.md#the-security-floor) stands for it on the head: a fresh `security-engineer` judge's
ruling and a follow-up issue, under full autonomy or, with it off, the team's `github.autoMerge.allow`
([its consent](config.md#the-consent-of-the-residual-and-security-floors)).
A row goes when the body's line lands before any ruling on it; once a pass holds a ruling on it the row stays,
so a session skips it. A printed `accepted_by` adds nothing.
A row is one per title and file, and `pass` is the first pass holding it. A carried row stays on later heads, because a
carried ruling cannot see a real fix, so a session skips a row whose defect is fixed or that already has its body line.
A low finding recorded with
`--findings-file` keeps its own state: the session classifies it with `aidrian pr disposition`, writes the residual
into the body, and attests it `accepted`. Attestation reads a finding as that command does with `--source bot --round`,
at the record's round count, as the step reads an exec reviewer's, so a late residual the command gives is accepted there
too. A finding with no likelihood or affects still needs them, except a late low one, which `lateRound` takes with or
without axes. A pass attested on a head whose round no step has opened yet reads the round before; the step that opens
the round reads its findings again at the new round, so a late residual stops blocking there. A code comment the residual needs is a [quiet push](#rounds), so neither opens a round.

### The reviewer's axes

An exec reviewer may rate each finding on `likelihood`, `affects`, and `cost` besides its severity, and `codex-local`
always does ([Reviewers](#reviewers)). The step reads a finding that carries both `likelihood` and `affects` as
`aidrian pr disposition --severity <s> --likelihood <l> --affects <a> --cost <c> --source bot --round <round>` reads it,
in any round, with `cost` `bounded` when it is left out:

- `accepted_residual`: the finding is recorded `accepted`, with that disposition and `accepted_by: "table"`. It blocks
  nothing, and `residuals` lists it as it lists a late-round one, so the session writes it into the body's Accepted
  residuals. A repeat on a later head settles against it as a prior finding does ([Reviewers](#reviewers)), but only
  on the repeat's own rating: below. Above `low`, that body line settles no repeat at any severity, so it never turns
  the hold into a waiver of the residual.
- `acceptable_as_is`: recorded the same way, with no row in `residuals`, since it needs no body line. Today's table
  gives it to no finding that carries both axes.
- `fix_now`: the finding blocks, as one with no axes does, and needs a fix.
- `drop_unless_cited`: the finding blocks until round N, unless a residual line of the body,
  `<title> (<file>): <why>` with the engine's title, names it ([Findings one by one](#findings-one-by-one)).
  A security finding of any severity, low included, still needs a fix, and no body line names it. So does a `fix_now`
  finding from an exec reviewer or with no reviewer's `accepted`; an itemized one its reviewer recorded `accepted`
  clears by a body line.

The table rules this way only on a finding of `medium` severity or lower that is no security finding: not `critical` or
`high`, no `security` flag, and on no pass the head's plan holds to the security reviewer, the rule a residual line of
the body follows ([Findings one by one](#findings-one-by-one)). A high, critical, or security finding blocks whatever
axes it carries. A security-marked exec finding, or one on a pass the plan holds to the security reviewer, is never
ruled as a repeat by this step, rated or not, nor accepted by the table: it blocks. Only the late-round rule takes a late
low whatever its security mark, and such a low holds auto-merge for the Human instead ([Late rounds](#late-rounds)). A security mark a twin brings later makes an accepted finding block again on the write that brings it:
the pass's `open` count follows, its index entry opens, and `residuals` lists it no more. A late low the late-round
rule accepted is not reopened this way: its mark holds auto-merge for the Human instead ([Late rounds](#late-rounds)). A finding without both axes keeps the rules above: a late
low is a residual, and everything else blocks. The late-round rule comes first, so a late low is `accepted_by:
"late-round"` whatever its axes. A reviewer's printed `state`, `disposition`, or `accepted_by` is never read.

A repeat that carries `likelihood` and `affects` counts as ruled, whatever settled finding it names, only when its own
current rating would let the step accept it in this round, by the same guardrail and on the same pass. A repeat now rated
so the table says to fix it, now marked `security`, or on a pass the plan holds to the security reviewer stays a new
finding, named in the pass's `dropped` notes, and blocks. A repeat without them keeps the rules of
[Reviewers](#reviewers), unless it is marked `security` or on a security pass, where it stays new and blocks too. The
rating is read only on a live finding as the step records it: a ruling, a round's entry, and a carried ruling keep none,
and an anchored residual reads none.

So a medium that needs a coincidence of rare conditions no longer holds a pull request open until the round cap, while a
medium that is routine for users still does: that is the table's answer, and the reviewer's own axes, never the
session's, give it.

Auto-merge stays as strict as at the round cap, and every hold on a residual above `low` stays as it was. While a pass
record holds a finding above `low` the table accepted, as its listing or as a repeat ruled on it or carried, not ended,
`aidrian pr auto-merge` refuses and the merge waits for the Human, as it would for that finding open at the cap, and no
judge's waiver at the round cap stands ([config.md](config.md#when-it-is-on)), unless [the residual
floor](config.md#the-residual-floor) stands for it on the head: a `medium` at its peak, a fresh `product-manager`
judge's acceptance and a follow-up issue, under full autonomy or, with it off, the team's `github.autoMerge.allow`
([its consent](config.md#the-consent-of-the-residual-and-security-floors)). A `high` or `critical` one always waits.
A `low` one lets it through.
A review step that runs the pass again and returns nothing of it ends the hold of a listing. A ruling on it is weighed
again on each later head by a pass whose files include the finding's, or a full pass with no file list (a delta pass
covers only the files of its list, or any, that its range changed, and none when git cannot read that range), rather than carried:
the pass input gives it among `priorFindings` as a context copy with nothing that settles, as it gives an ended waiver,
so a review that no longer reports it ends the hold, and a report of it is a new finding the table rules on afresh,
which holds again when the table accepts it above `low`. A pass over other files only, such as a delta that merged the
base branch or a push that changed only other files, cannot weigh it, so it carries the ruling as before and its silence ends nothing. This holds whether or not
the body lists the residual: its line settles no repeat of the finding at any severity ([Reviewers](#reviewers)), so no
waiver takes the hold's place. A ruling marked security is carried as before, so only a security pass's
release ends its hold.

`aidrian pr attest` never ends a hold by leaving the finding out: this one, that of a late low marked security
([Late rounds](#late-rounds)), or that of a finding above `low` a residual line of the body accepted
([Findings one by one](#findings-one-by-one)). Each such entry of the result it replaces stays once in the new one's
`carried`, marked `attested` with the last head the pass reported it on, and a later step keeps a marked entry unless its
own result lists that finding, returns it as a repeat, or holds it. A copy of it only offered to the reviewer ends nothing.
A slice that a push repacks or halves keeps its marked entries, and nothing else, until their release; it is no pass of
the head's plan, so a security finding it holds waits for the Human.
The Human ends such a hold, or a **release**: an attest over a pass that holds the finding, whose findings file lists it as
`fixed` with its `id`. It ends the hold in every pass, and the verdicts recorded for the head stay when it brings none.
It is refused whole, with the reason and the next thing to do, and records nothing, unless:

- the last review step finished its review of that head (`received` or `none_needed`), or a step dispatched that pass to an
  agent on that head, whatever it returned after, the round cap included;
- no result of that head reports the finding, in any pass, as a listing not fixed or as a repeat, an entry `attested` on it
  included. On a head a clean merge from the base branch carries, the results of the head the review carries from count too.
  On any other head, a result carried from an earlier head does not count as that head's report, nor does an earlier one
  that a review of only a conflicted merge's resolved files replaced, so the release then rests on the attest's word;
- the holds under that `id` are one finding, with one mint mark;
- for a finding marked security, `high`, or `critical`, that pass is one the head's plan holds to the security reviewer.

### Small gaps

A low finding is fixed in the pull request when its fix is trivial, and when its fix is bounded and it reaches users or
operators at routine or plausible likelihood. Every other low finding is `drop_unless_cited`: one that reaches only internal
readers or revenue, needs a contrived setup, or costs a structural change. It is fixed only when it cites a written
project rule or documented anti-pattern, which `aidrian pr disposition --cites <doc>#<section>` and a manifest finding's
`cites` record: the table then gives `fix_now`. The late-round rule above is the bound: from round N a low bot
finding is a residual, cited or not. An exec reviewer's low finding the table gives `drop_unless_cited` on its own axes
blocks until round N, or until a residual line of the body names it ([The reviewer's axes](#the-reviewers-axes),
[Findings one by one](#findings-one-by-one)); one that cites a written rule is `fix_now`, and never clears that way.
A security finding of any severity, low included, still needs a fix, and no body line names it. So does a `fix_now`
finding, a cited low included, from an exec reviewer or with no reviewer's `accepted`; an itemized one its reviewer
recorded `accepted` clears by a body line ([Findings one by one](#findings-one-by-one)).

Two routes still keep a small gap out of the pull request: the `pr-review` skill's `pre_existing`, for a failure that also
happens at the base, and the `issue-implement` skill's new issue, for work found outside the issue's scope.
With config.json `review.fixSmallGaps` true, a gap on either route whose fix is trivial on the table's cost axis is
fixed in the same pull request instead: the finding stays `open` and the table gives its disposition.
`aidrian pr disposition --manifest <file>`, run in the project, lists each finding set `pre_existing` with a trivial
cost under `status_drift` and exits 1. Off, the default, both routes stay as they were.

### Product feedback in the rounds

[Product feedback](config.md#product-feedback) is no stage of the plan: its walk needs the session's browser tool and a
running app, and it returns feedback, never a verdict. In a project that turns it on, the flows that open a draft,
`pr-review-loop`, `orchestration`, and `autopilot`, run `aidrian pr product-feedback status` once after the draft opens and
before the first bot round, and the `pr-product-feedback` skill when it says `not_run` or `stale_read`. After that run, or when `status`
says `unanswered` because an earlier run left items unanswered, the flow answers each unanswered item with the command
`status` prints, each defect `fix-now` and each minor `defer` with a reason or a question to the Human, and routes the
`fix-now` items, so its fixes go through these rounds like any other change. Any other owed reason waits for the
ready step, which owns the re-check, so nothing is re-checked mid-round.
The loop skips the feedback comment the gh user wrote, by its `aidrian-product-feedback` marker: its items are answered
through `aidrian pr product-feedback answer`, never in the triage table, and a later run's edit of it is no new review item.
Before marking the draft ready, each flow, `pr-merge-when-green` included, runs `status` again; when only fixes not re-checked are
owed, the skill's re-check run, then `status` once more. On any other exit the draft stays a draft. The
[ready hold](hooks.md#ready-hold) refuses marking it ready while `status` says owed, and the steps are in the skill's
`references/in-a-flow.md`.

### Accepted residuals against decisions

A `## Accepted residuals` item, or an item of the section config.json `github.pullRequest.residuals.section` names, is a defect
the branch ships on purpose. Before the body ships, `pr-write` sets each one against the decisions on record:
`aidrian decisions residuals --body <file>` sets each item against every decision marker in the indexed docs (id, status, wording,
doc and line), a marker whose class no list holds included and a `rejected` one left out, since it is no rule, and the
`## Consequences` lines of each ADR in `docs/adr/`, or the folder `--adr` names, an ADR whose Status starts `Superseded` skipped
with a note; no `docs/adr/` is an empty list, an `--adr` that is no folder fails, and with no project folder the record is the ADR
lines alone. It lists each decision and each ADR line once, then each residual by its number, and every residual is set
against the whole record, so the listing grows with the residuals plus the record, never their product; `--json` prints it
pretty, one value a line. `--residual <n>` lists one residual, and `--path <doc or folder>` every decision and ADR line there,
with no cap; neither goes with `--judged`, which checks rows against the whole record.
An ADR, or an ADR folder, that is there but does not read is a problem of the record, never an empty list.
It reads the branch's working copy, so a marker or wording the branch changes must already show in the body's
Decisions. That part is deterministic. When the list holds no decision and no ADR line, it ends
`nothing on record: no judgment owed` and exits 0, `--judged` or not, unless part of the record did not read (an index problem, a
doc or an ADR that does not read, a failed git scan): then it prints those problems and exits 1, and `--json` gives them as
`problems`, each `{ doc, line, problem }` with a null `line`. With lines on record, each problem is a note.
Otherwise whether a residual contradicts a decision is a judgment, so `product-manager` returns one row per residual owed,
`{ residual, contradicts, evidence }`, with `contradicts` a decision id or ADR `path:line` from that list, or null, and `evidence` the wording it contradicts.
The listing prints `record`, the record's hash, null when nothing may be kept, and the judged file is `{ record, rows }`
with that hash beside the rows. A hash of another record than the judged run reads, as of rows judged before a merge or
with another `--adr`, exits 1: list again, and judge again. A run that exits 0 and is given its record keeps the clean
verdict of each residual it has a row for in `<state>/decisions/residual-verdicts.json`; a bare array, or a null
`record`, validates and keeps nothing, and a note says so. A verdict is two hashes: the residual's text, and the whole
record, which is every listed decision's id, status, and wording, every listed ADR line with its path and number, and
the ADR folder. A decision with no wording on record counts with its whole doc, where the judge reads it. A later
listing over the same record marks such a residual `kept` and names the others in `owed`; with none owed it ends `every
residual was judged against this record` and exits 0, `nothing: true` in `--json`. `--judged` needs no row for a kept
residual, though one given counts, and its exit covers the whole body. A kept verdict that another run dropped before
this one answers exits 1: list again, and judge again. A judged run that needs a kept verdict and cannot take the store's
lock, whatever the error, such as another run that holds it past the wait or a folder it may not write, prints `the kept
verdicts cannot be checked` on stderr with no verdict, and exits 1: run the same command again, or list and judge with
`--rejudge`. With every row its own, a run needs nothing from the store: its answer stands, and a note says the store was
not written. A changed character of a residual, or any change to the record, makes it owed again, and a row that says a kept
residual contradicts something drops its verdict. Nothing is kept from a
run that exits 1. Nothing is kept or reused under `--residual` or `--path`, with no project folder, for an item the body
holds twice, or while a decision or an ADR could not be read, or a marker problem is off every listed marker, such as a
marker that does not parse or one in a doc no index lists; a note then says so. `--rejudge` reuses nothing. A store that
cannot be read, or that the command does not recognise, holds nothing, and a write that fails under the lock is a note. In a confined project run session, where
`<state>/decisions/` is not writable, nothing is kept, and a run that needs a kept verdict exits 1.
`--judged <file>` validates the rows: an owed residual with no row, a residual with two, an item the body holds twice, a
`contradicts` that names nothing listed or an id two markers hold, or one with no evidence is invalid. The command prints each contradiction as
`residual -> id, doc:line`, or `residual -> path:line` for an ADR line, and exits 1 on any contradiction or invalid row; 0 when
every row is null, or when the body has no such section or an empty one. The skill fixes or drops each contradiction and ships
only on 0. Dropping means the residual leaves the body because the defect no longer ships, or because it is shown to be no defect,
with one line of why left in the body; deleting the bullet while the defect still ships is never a fix. A decision found out of
date is revised only through its own route, never reworded on the branch to let a residual pass.
The decisions check changes no round or verdict. The review step reads the same items as settled residuals: for an exec
reviewer's repeat, one waives a `low` repeat, or, when it names a finding of `medium` severity or lower raised on the review
record, a repeat up to that finding's severity, in that finding's file ([Reviewers](#reviewers)). A pull request from outside
gives the review step no residuals.

### Out of quota

When a reviewer runs out of quota, `codex-local` on this machine or the review bot's usage-limit notice, the step
returns `blocked_quota` and records the stop on that head in the record's `quotaStops`: the stage, the reviewer, every
pass of that reviewer in the stage (the slices and cross pass of a split too), and the reason. There is one stop per
head, stage, and reviewer, so a second reviewer out of quota in the same stage keeps the first one's stop and choice.
The stages before it have already run. The result asks the Human one `question`, with three `options`, the recommended one first, each with
the command it `run`s:

| Option | `run` | What replaces the stopped passes |
| --- | --- | --- |
| Run a critic agent | `aidrian pr review <PR> --quota-fallback agent:critic` | one pass of the read-only `critic` agent on the whole change, `fallback:<stage>:<reviewer>:critic`, returned as `dispatch` and recorded with `aidrian pr attest` |
| The Human reviews it | `aidrian pr review <PR> --quota-fallback human` | the Human's review: `human_required` with `aidrian pr signoff <PR> --stage <stage> --head <sha>`, which the Human runs in their own shell |
| Wait for quota | none | nothing: the review stays stopped, and a later push runs the reviewer again |

A pass of the stopped reviewer that finished before the stop, such as the slices of a split that answered, stays in
its stage under either choice: its open findings still block, and the fallback pass reads them as `priorFindings`, each
with the `pass` it came from. Such a pass meets no `independent-model` requirement, having reviewed only part of the
change. One `aidrian pr signoff --stage` signs every reviewer of the stage the Human chose to replace on that head.

`--quota-fallback` takes `agent:<name>` for any agent, or `human`. Nothing picks a fallback without it: with no flag,
a stop stays `blocked_quota`. The flag answers a stop on the current head only, and fails when that head has none;
the choice holds for that head, so the next push runs the reviewer again. The
`review-fallback` rule ([hooks.md](hooks.md#bash-rules)) refuses the flag from an agent unless the Human picked that
option in the session, and the `review-signoff` rule keeps the stage sign-off the Human's, as a flow's is.
`aidrian pr signoff --stage` signs only a stage the Human chose to review after its reviewer ran out of quota on that
head, so it never skips a reviewer that has its quota.

Neither fallback is an independent review. The critic runs on the session's own model, so its pass never meets
`independent-model`, whatever its reviewer is named, and the Human's sign-off does not either. A plan that requires
`independent-model` gets no options: its `blocked_quota` carries `fallback_refused` instead, and the flag returns
`unsatisfied` with the same reason. Every result on a head a fallback replaced carries `quota_fallback`, and the
summary comment, or the local record under `review.record: "local"`, says in a line per stop which stage ran on a
fallback, or on the Human's review, because the reviewer was out of quota.

For the [merge guard](hooks.md#merge-guard), a quota stop is an open review: the head's outcome is `blocked_quota`, and
a merge is refused. A fallback counts as review done only once the step after it returns `received` on that head: the
critic's pass recorded, or the Human's stage sign-off read by the next `aidrian pr review`, as a flow's sign-off is.

### Extra rounds

At the cap, more review is sometimes worth it: a real finding is left, and the rounds are shrinking. Often it is not:
the same findings come back, the fixes grow the change, or the review wanders into other files. `github.extraRounds`
decides, as the base branch commits it, with `github.maxExtraRounds` (2) as the ceiling ([config.md](config.md#keys)).
It applies to `aidrian pr review` and to `aidrian pr await-review --request`, which count their own rounds.

Before the cap, the cost stop of the [review rules](../plugins/aidrian/skills/orchestration/references/review-rules.md#proportion) asks it earlier.
The session stops before the next pass when the fixes since round 1 pass half of what the pull request first added,
or a finding comes back at a spot already fixed.
Under full autonomy or the team's auto-merge consent, [the proportion stop](#the-proportion-stop) files the overflow
and asks no one. Otherwise,
whether the rest is worth its cost is a `scope` decision.
Its options: fix the open findings within the round cap,
record the open findings whose disposition is `accepted_residual` as accepted residuals; any other follows its own disposition action;
or split the pull request.
The session runs `aidrian decisions resolve --domain backlog --class backlog-rank --reversible no,no,no,no` ([Decisions](config.md#decisions)).
Its class is `backlog-rank`, since the question is which findings get fixed now and which become residuals or follow-ups.
Under `decide`, with `secondLook` `null` or its `minSeverity` above `low`, this stop's severity, the session fixes within the round cap.
The record is the `decision_made` row `resolve` logs and one line in the session's report: it writes no rule, so it takes no marker.
A `decide` with a `secondLook` at `minSeverity` `low` names a second look for this stop, which records nothing for one to read.
So the session runs none and treats the answer as `ask`.
Under `ask`, the Human answers, and an unattended run parks it with class `scope`, whatever `unattended` says.
The stop changes neither the cap nor the rules below: an extra round over a red flag always needs the Human.

1. `"off"`, or the ceiling reached: `round_limit`, as before, but for [the closing round](#the-closing-round).
2. **Signals.** The command reads the round history and computes four signals. A red flag is no dead end: it goes to
   the judge as evidence, in `extension.red_flags`, and an extra round over it always needs the Human, under `"auto"`
   too:
   - **converging**: the last round left fewer open findings than the round before. Equal or more is a red flag.
     A review-bot answer with no inline comment counts one open finding, a floor, since it may hold more.
     A floor decides only what it proves: a floor at least the previous exact count is a red flag,
     an exact count under the previous floor converges, and anything else leaves the signal unknown.
   - **looping**: a finding comes back after a fix, in the same file within 3 lines, under the same title (its words of
     four letters or more, without markup, in any order), or in the same file with the same body, so a finding reworded
     at a moved line still loops. Two bodies are the same when each holds at least 6 distinct words of five letters or
     more, and the words they share are at least 60% of the smaller body's. Each round keeps a finding's first 600
     characters of body for this match, as its `excerpt`, never as its `body`, so a reader of the whole finding, such as
     the security stand-in at the cap, takes the pass's report. The judge's copy of the round history leaves the excerpt
     out, and no posted copy of the record holds it, since a text check over the cut alone can pass where the whole body
     failed. A machine that builds on a copy fills the excerpt back from the same round of its own record, by the
     finding's id and mint mark, so on another machine a round holds no excerpt, and the body match there pairs nothing. The body match reads the review step's own rounds
     alone: the bot's rounds that `aidrian pr await-review --request` counts keep each inline comment's title and
     place, never its body.
   - **drifting**: a finding after round 1 sits in a file the pull request did not change at its first round.
   - **bloating**: the fixes since round 1 added more than 50% of the lines of code (outside `review.nonBehaviour` files) the pull request first added, and more
     than 40 lines. A fix is how the pull request's own diff (each head against its merge base with the base branch)
     changed between rounds, line by line per file, without `review.ignore` files. Lines the base branch gained are in
     neither diff, so merging or rebasing on the base is no bloat, even in a file the pull request changes too. Only
     code counts as fix growth: lines added to `review.nonBehaviour` files, such as Markdown, are no
     bloat, since rewording a doc across rounds is normal review work. A pull request of only such files never bloats.

   Drifting and bloating measure a round from the head it first reviewed, so what a [quiet push](#rounds) added is that
   round's fix, and a file it added is not one the pull request first changed. The history's `fix` is measured the same
   way; only `unreviewed_head.fix` starts from the head the last round moved to.

   A signal the history cannot read, such as looping when the reviewers recorded counts and no findings, is unknown,
   not red. A history with no readable signal is a red flag.
3. **Judge.** The status is `extension_check` (exit 10). It carries `extension`: each round's open findings,
   with their files, lines, and titles, each fix's size, the pull request's files, its title and body, and the signals.
   `dispatch` names a read-only `code-reviewer`, which answers whether the fixes deviate from the goal, loop, or
   over-engineer, and whether the open findings are valid and at least medium, with evidence, and answers each red
   flag as real or a false alarm. It records its word:

   ```sh
   aidrian pr extend <PR> --verdict extend|stop --reason "<evidence>" [--head <sha>] [--check <id>]
   ```

   Under the [unattended waiver](config.md#unattended-waiver), the step's JSON also carries `waiver`, the waiver's gate on this head.
   Only when `waiver.may` is true, the brief offers the judge a third verdict, `land`.
   `land` means the cap stands, and the pull request may merge with its open findings filed.
   `record` is then the `land|stop` line, ending in `--judge <agent id>`, the agent id the host returned for the judge.
   `record_extend` is the `extend` line, with no `--judge`, which `extend` refuses.
   [At the cap under autopilot](#at-the-cap-under-autopilot) says what `land` and a `stop` with `--judge` record.

4. **Grant.** `stop` and `land` are `round_limit`. `extend` grants the round under `"auto"` when no red flag stands. Under
   `"ask"`, or over a red flag, the status is `extension_ask` (exit 11), with a `question` and `options` for the Human,
   and the session records the answer. The question names the red flags, by name only:

   ```sh
   aidrian pr extend <PR> --human approve|deny [--check <id>]
   ```

   **The unattended rule.** On a check opened under `"auto"`, while the base branch still commits it and the
   [unattended waiver](config.md#unattended-waiver)'s two switches count for the pull request, an `extend` over a red
   flag asks no one: it stops the check, `by: "unattended"`, and the cap is `round_limit` with no `question` or
   `options`. It keeps `raise`, the Human's own command for one more round, so a Human who attends later still has it.
   For the review step's check, the same review command run again, with the options it was run with, any `--with-bot`
   included, reports `round_limit`, and offers the waiver's judge only where the waiver's gate lets it run, such as once
   the review bot passed the current head; otherwise the stop stands with no judge
   ([At the cap under autopilot](#at-the-cap-under-autopilot));
   for the bot's, the stop is reported as it stands.
   The switches are read as the merge guard reads them: the team's `github.unattendedWaiver.allow` from GitHub on the
   default branch and the base, never the working copy, and this machine's switch. The base's `github.extraRounds` comes
   from that same read, so a stale local ref never turns the rule on. A read that fails counts as off.
   The record keeps the judge's reason and one naming the red flags, and the summary comment lists the check as
   `stopped by the unattended rule (over red flags: ...)`. `"ask"` always asks, and with either switch off, so does `"auto"`.

At the cap that stands, `round_limit` carries a `question`, `options`, and `raise` when the repository is known: the
question names `<owner>/<name>#<PR>` and `--max-rounds <N>`, its first option starts with "Approve", and `raise` is
`AIDRIAN_ALLOW_EXTRA_ROUNDS=1 aidrian pr review <PR> --max-rounds <N>`, with `--with-bot` when the step ran the bot
(`aidrian pr await-review <PR> --request` for the bot's rounds alone, `"off"` included), ending in
`--repo <owner>/<name>`, the repository the question names. A wait on a `--reviewer` other than the configured one prints
no raise and runs no check at the cap: its rounds are that reviewer's, and the reruns the check prints name no
`--reviewer`, nor does the `review-rounds` rule approve one. The raise runs
from a checkout whose remotes name the repository, as the `review-rounds` rule requires. `<N>` allows exactly one more round of the cap that stopped, the bot's when
its cap stopped `aidrian pr review --with-bot`. The session asks that question word for word, and on the first option runs `raise`: the `review-rounds` rule
reads that one answer as the grant, so no second question follows, and a second round needs a new answer.
At the cap that stands, `stop` or the ceiling, the merge guard asks the Human to ship with the findings filed or to
grant more rounds. When every open finding is low and the Human answers in their own words that the session decides,
the session records that answer with the follow-up issue, `aidrian pr delegate`, and merges naming the head:
[Merge guard](hooks.md#merge-guard). Under [full autonomy](config.md#the-round-cap-floor), the session asks no one when
every open finding is `medium` or lower at its peak and none is a security finding: it files them as one follow-up
issue, records it with `aidrian pr file-findings <PR> --issue <issue> --head <sha>`, and, as after a sign-off, marks the
draft ready and merges naming the head through the `pr-auto-merge` skill, or leaves both to the skill or agent that ran its loop.

**A fix no round reviewed.** The cap often meets a fix pushed after the last round: `aidrian pr review` cannot open a
round for it, and `aidrian pr await-review --request` reaches its cap only on a head the bot has not reviewed. Against
the new code, the last round's findings read as fixed, so the question changes. When the last round of the history
is on another head, `extension.unreviewed_head` carries `{ head, from, fix }`: the head, the last round's head, and
the fix between them, that push's own size even after a quiet push moved the round. The judge then decides whether the last round's findings were valid and at least medium, read at
`from`, and the fix is small and answers them; `extend` means "review this fix". The red flags and
`github.maxExtraRounds` still bound it, and nothing but [the closing round](#the-closing-round) grants a round by itself. Under `"ask"` the `question` names the
fix head, and keeps `#<PR>` and `round <N>` as the only pull request and round it names. When the cap still stands,
`round_limit` carries `unreviewed_head: true`, and the summary comment's **Extra rounds** list says the fix head is
reviewed by no pass, so the Human sees it before merging. A stop made earlier stands after a push too, and says the
same of the new head. The ceiling reads no history: it compares the head with the last round's head alone, from the
record's rounds or the bot's last review, and says the same. `"off"` reads nothing and does not say it. Once a later
`aidrian pr review` round reviews that head, the line goes away; a bot round's line stays until the next check at the
bot's cap, in the same round or a later one.

<a id="the-closing-round"></a>**The closing round.** Only a review pass on the head closes a finding, so a fix pushed past the cap stays open until a round
reviews it. Under [full autonomy](config.md#the-closing-round), where the cap would stop with `round_limit`, or ask the
Human, on a head no round reviewed, it grants one more round instead, with no judge and no Human. It is one ordinary
round of the whole plan on that head: it skips no pass, flow, or check, and what it leaves open caps again.

- One a pull request for the plan's rounds, and one a review bot for `aidrian pr await-review --request`, ever, whatever head it names.
- It stands outside `github.maxExtraRounds`, so it adds to the cap beside the extra rounds. `"off"` still grants none.
- A check waiting for its judge goes first. After a `stop`, or an `extend` the Human would answer, `aidrian pr extend`
  records the grant itself, and its `next` says to run the step again. The Human's own `deny` stands.
- The step or the wait that meets the cap goes on with that round in the same call: it returns `dispatch`, or asks the bot.
- A push before the round opens moves the grant to the new head, still one round, with no signal read again.
- A head a round reviewed, and one that only [caught up with the base](#rounds) in `aidrian pr review`, are no such fix: nothing changes there.
- It counts only while full autonomy is on: turned off later, or not readable, the cap is the one without it.
  A grant whose round had not opened is then `stopped`, with the fix head named as reviewed by no pass, and a cap after the switch is back grants one again.

The entry is `granted` with `by: "closing"`, listed as `granted by the closing-round rule`. The switch is read from GitHub
only when the cap asks it, and only when the base branch, as this checkout has it, allows full autonomy.

A bot's check, its question, and its grant are for the reviewer whose rounds it read: each bot entry names that
reviewer, and another reviewer, such as the one a checkout with another `github.reviewer` waits on, never takes it, counts
it, or reads it again on a new head. An entry with no reviewer, which an earlier version or an override wrote, belongs to
none, so the cap is checked afresh. The plan's entries name none. The summary comment's record keeps the reviewer. Before another machine records a verdict or an answer on a private pull request's check, the review step runs on that machine first: the `review-extend` rule reads only the local record, and refuses until it holds the check. A public one's record restarts there, as every check does.
Each check has an id, `plan` or `bot:<reviewer>` (`bot` for an entry with no reviewer), and the record commands the
step prints name it with `--check '<id>'`, so a verdict or an answer lands on the check that asked for it, and a delayed
one for a check already settled lands on no other. With no `--check`, `aidrian pr extend` refuses while two checks wait,
and the `review-extend` rule reads the Human's answer against the check the call names.

A grant is exactly one round: the cap rises by one, and the next cap runs the check again. It adds to the cap in
force, the base branch's or an explicit `--max-rounds`, in both commands; a `--max-rounds` above the base branch's cap
still needs `AIDRIAN_ALLOW_EXTRA_ROUNDS=1`, grant or not.

Every open decision but the closing round is bound to the head its signals were read on: a check waiting for the judge or the Human, and a
grant whose round has not opened yet. When the pull request moves, the next step reads the signals again on the new
head. A new red flag sends it back to the judge, a grant or a Human's approval included, so a push after the verdict
cannot carry a bloated fix into the extra round unseen. Without one, a grant stands, and so does a check waiting for
the Human, on the new head: the push is most often the last round's fix, the very change the extra round would review,
so the Human's answer, given before or after it, records with no second judge run. `aidrian pr extend --human approve`
and `--verdict` are refused once the pull request's head is not the one the check was for; that refusal says to run
the review step again, which moves a check with no new red flag to the new head, and then the same answer records. A bot request on an extra round goes out only for the head its grant was read on: when the
pull request moves between the reads, or during the wait, the command reads the grant again on the head it would ask
about, and posts nothing when a red flag sends the grant back to the judge. A bot request records the raised cap in its comment, as a Human's `--max-rounds` does, but a later
run counts that record only under `AIDRIAN_ALLOW_EXTRA_ROUNDS=1` with no `--max-rounds`: otherwise the cap is its
`--max-rounds`, or the base branch's, plus the grants still valid, so a revoked grant stays revoked. Each decision is an entry
in [the record](#the-record), listed under **Extra rounds** in the summary comment, which `aidrian pr extend` and
`aidrian pr await-review` write too, so another machine continues from the same checks and grants (with `review.record:
"local"`, the state folder only). It is also a `review_extension` row in the
[dispatch log](dispatch-log.md#review_extension-when-a-check-at-the-round-cap-decides), which `aidrian report reviews` counts.

**Trust.** The `review-extend` rule ([hooks.md](hooks.md#bash-rules)) lets an agent's `--human approve` run only when
the session's transcript holds the Human's answer to an AskUserQuestion that names the pull request with its
repository (`<owner>/<name>#<PR>`, as the question the review step prints does; `#<PR>` alone in a checkout with no
remote), given after the judge's verdict, with the option that starts with "Approve", where the question or that
chosen option names the round it grants (`round <N>`): a question reworded as "Grant a fourth review round?" counts
when the option picked is "Approve round 4". When both name a round, they name the same one. The repository is the call's `--repo`, one of this checkout's remotes, else the one repository the remotes
name; a checkout whose remotes name more than one needs `--repo`, which the review step prints on the extend commands
there. `aidrian pr extend` itself acts on that one repository: `--repo`, else the one the forge names for the pull
request, as the review step does, else origin; it reads the head, the record, and the summary comment there, so in a
fork checkout an approval never lands on the fork's pull request of the same number. Claude Code
writes that answer to the transcript, a file in the agent's own account, so an agent with a shell could forge one there:
a residual the rule accepts. A host without such a transcript, such as Codex, leaves the approval to the Human,
who runs the command in their own shell. `--human deny` always runs. While the check waits for the judge, the deny of an
approval names the judge's route: run the review step again with the options it ran with, such as `--with-bot` and
`--max-rounds`, run the `dispatch` it prints, record its verdict, and run the step once more. After a
judge's stop, nothing waits for an answer, so the deny names the route to one more round: `AIDRIAN_ALLOW_EXTRA_ROUNDS=1` and
`--max-rounds`, on the Human's answer or typed grant, naming `--repo <owner>/<name>` in a checkout whose remotes name more than one repository.
The rest is the record's trust: the judge's verdict, like an attest, is the session's word, and an agent with a shell could write the state file directly. So the
signals and the ceiling are computed by the command at every cap, a verdict over a red flag reaches the Human, or
stops under the unattended rule, never a grant by itself, and under `"auto"` the most a false verdict buys is `github.maxExtraRounds` rounds, every one
listed on the pull request.

### At the cap under autopilot

Under the `autopilot` skill, and in each issue's session of a [project run](config.md#project-run), no one is there to
answer at the cap. An extra round goes as [Extra rounds](#extra-rounds) says: under `"ask"`, or over a red flag, it is
parked as a decision for the Human. Under `"auto"` with the waiver's switches on, an `extend` over a red flag is
`round_limit` instead, by [the unattended rule](#extra-rounds), if the check opened under `"auto"` too, the mode its step
read from the local base ref, so a local base still on `"ask"` asks the Human whatever GitHub holds. The same review
command run again, with the options it was run with, any `--with-bot` included, reports `round_limit`, and offers the waiver's judge only
where the waiver's gate below lets it run; otherwise the stop stands with no judge. The bot's cap, from `aidrian pr await-review --request`, offers none and reports the stop.
What follows on the current head is the [unattended waiver](config.md#unattended-waiver), on one route with no gate command of its own.
At `extension_check` and at `round_limit`, `aidrian pr review` reports the waiver's gate in its JSON as `waiver`: `{ may, why }`.
It is the gate `aidrian pr waive <n> --gate` runs, read for the record the step just wrote.
At `extension_check` it reads the cap as the judge's stop would leave it.
The gate checks more than this list, such as the waiver's two switches, telemetry, and every flow of the plan:
[Before a judge rules](config.md#before-a-judge-rules) and [What it covers](config.md#what-it-covers) hold every check.
Among them, on exactly that head:

- the open findings of this machine's own reviewers, the local and independent stages, are the whole cause of the cap,
  each listed, each of `medium` severity or lower, and none a security finding, of a security pass, or of the
  `security-engineer`;
- a review round stopped on the head: a cause judged past the cap by attested results alone (`past_cap`) is never waived;
- the cause was not rebuilt from an older plugin's record (`reconstructed`), which keeps no flow check or bot result;
- the review did not stop at [the proportion stop](#the-proportion-stop) (`proportion`), which only its filed follow-up
  issue or the Human decides;
- the forge's review trail lists every changed file, at most 100, with each rename's old path read;
- no sign-off of the Human's is owed on the head;
- the review bot passed exactly the head on the forge: a verdict never stands in for it;
- the host confirms the judge's dispatch in the dispatch log, which Codex cannot, and no judge has ruled on the head yet;
- in a project run, the run has merged fewer than 3 pull requests on a judge's verdict (`WAIVED_MERGES`), and the pull
  request is in the repository the run pinned. Past that budget, the issue parks for the Human.

With `waiver.may` false, `why` says which check refused, no judge is offered `land`, and the session reports the stop with that line.
With `waiver.may` true, one judge rules on both questions:

- At `extension_check`, the check's own judge may rule `extend`, `stop`, or `land`.
- At `round_limit`, where no check runs, the step's `dispatch` names one read-only `code-reviewer` that rules `land` or `stop`.

The session records the judge's verdict with the line the step gave for it.
With `waiver.may` true, `record` takes `land` or `stop` and names the judge's agent id, and `record_extend`, at `extension_check` only, takes `extend`:

```sh
aidrian pr extend <PR> --verdict land|stop --reason "<evidence>" --head <sha> --judge <agent id>
aidrian pr extend <PR> --verdict extend --reason "<evidence>" --head <sha> [--check <id>]
```

Otherwise, at `extension_check`, `record` takes `extend` or `stop`, with no `--judge`, as [Extra rounds](#extra-rounds) shows.

`land` stops a check waiting for its verdict, as `stop` does, and the cap then stands as `round_limit`, at the time and with the cause the step kept.
It asks the gate again on that record and head, and is refused, writing nothing, whenever the gate refuses.
Then it records the `waive` that `aidrian pr waive <PR> --verdict waive --judge <agent id>` records, through the same code.
The same checks hold it: the switches, the cause, the severities, the bot's pass, the dispatch log's judge, and the run's budget.
A `stop` with `--judge` records that command's `refuse`, so no second judge rules on the head.
After `land`, the session runs no review step on that head: a new step's outcome comes after the verdict, which then no longer stands.
`aidrian pr auto-merge` takes a standing `waive` for that head in place of `received`, and its JSON says
`"waived": true`; every check of [merge trust](#merge-trust) still applies.
`aidrian pr waive` stays for a session a person attends, and for older scripts; its `waive` needs `--judge` too.

When the merge stops after the review, an issue's session of a project run runs
`aidrian project stop-action <run> <issue>`, which prints exactly one action: done when the forge shows the pull request
merged as the result command records it, into the default branch after the attempt's start; merge, wait, update the
branch from the base, run the failed checks again, ask the review bot, or run one more review round of a new head,
each under its own cap; or park, which, like done, has no cap. The table of stops,
actions, and caps is in [Project run](config.md#project-run). A sign-off the Human owes, or a policy refusal, parks
before any update, since an update makes a new head and every sign-off and review of the old head no longer counts.

## The plan command

`review.planCommand` runs a project's own planner: it reads `{ base, head, changes }` on stdin and prints a plan in
the same shape as the built-in one. The built-in plan is computed too, and the two merge: the command may add depth,
flows, passes, and stages, and reorder stages, never remove or replace a built-in pass or flow: a pass with a built-in
pass's id is dropped, and the plan says so. A command that raises the depth gets the built-in plan rebuilt at that
depth when it names no pass of its own, and at `split` always, for the slices: a raised depth always has a pass to run.
A plan with no pass is `none_needed` only at depth `none`; above it, the step returns `unsatisfied`.
The command's passes then merge with the built-in ones per agent, so an agent both plans ask for is dispatched once;
a flow both plans name keeps the files and reasons of both. A pass with no `files` covers every reviewed file, so any
change to one runs it again on the next head. A plan that names a
reviewer nobody can run is refused. A failed command shows the last lines of its stderr, with token-shaped strings
masked. The command and its files are the base branch's, like the rest of the review config.

## The record

The review config of the pull request is read from its head commit, so a step run from another branch plans the
same review. Where the record lives is the base branch's, as this checkout has it, by full ref names: its tracking ref
`origin/<base>`, or with no such ref its own branch `<base>`; and for a pull request of a repository only another remote
names, such as a fork's parent reviewed with `--repo` or as the forge's default, that remote's `<remote>/<base>` alone, so
the round cap, the extra-round policy, and the flows that need a sign-off are the reviewed repository's own. When that ref
is not fetched the command refuses, naming the `git fetch` to run, rather than read origin's policy in its place:
`aidrian pr review`, `attest`, `signoff`, `settle`, `extend`,
`waive`, `ingest`, and `await-review --request` read `review.record` as that branch commits it. Each of them, and `request`,
which writes only this machine's record, holds the working copy to that branch first. These read the record with no such hold,
and that is their limit: `attest --check`, the review gate's read of it, and `await-review` without `--request`.
A command that holds refuses a checkout where:

- `state.dir` in its `.aidrian/config.json`, committed or not, differs from the base branch's:
  `the working copy's state.dir differs from <owner/name> <base>, and the review record is read from it`;
- its project folder differs from the base branch's, or the base's `.aidrian.json` cannot be read:
  `the working copy's project folder differs from <owner/name> <base>, and the review record is read from it`.
  A base with no config at all stays allowed, for the pull request that adopts aidrian;
- the state folder or the folder the records go in is inside a checkout of the repository, the main one or a linked worktree,
  as named or through a link, whichever way `state.dir` is set. The compare folds case and Unicode form on every disk, so on a
  disk that keeps case apart, a folder differing from a checkout only in case is refused too, and the refusal names that checkout.
  With `state.dir` set:
  `the state folder is inside this repository's checkout <top>, and the review record is read from it:`
  `in <config>, set "state": { "dir": null } for the default folder, or any folder outside every checkout of this repository,`
  `and commit that change alone in its own pull request, which gets no local review record, so the Human merges it.`
  ``Once it lands, on each machine, from a clean checkout on the base branch, move the old folder's contents to the folder `aidrian state` prints.``
  With `state.dir` unset, where the config has nothing to clear:
  `the default state folder is inside this repository's checkout <top>, and the review record is read from it:`
  `in <config>, set "state": { "dir": "<path>" } to a folder outside every checkout of this repository,`
  `and commit that change alone in its own pull request, which gets no local review record, so the Human merges it,`
  ``or set this machine's state root, `$XDG_STATE_HOME`, to a folder outside them.``
  `Once it is outside, on each machine whose folder moved, from a clean checkout on the base branch,`
  ``move the old folder's contents to the folder `aidrian state` prints.``
  The hold reads each listed checkout as git prints it.
  Or git cannot list the checkouts: `git cannot list this repository's checkouts, and the review record is read from it`;
- the path of the state folder or of the folder the records go in holds a line break, as named or through a link, wherever it lies,
  since git's list of checkouts cannot show such a path, with or without an answer from git:
  `the path of the state folder or of the folder the review records go in holds a line break,`
  `which git's list of checkouts cannot show, and the review record is read from it:`
  followed by the same move as above, to a folder whose path holds none;
- the folder the records go in is itself a checkout of any repository, through a link too, with `state.dir` set or unset:
  `the folder the review records go in is a checkout, <folder>, and the review record is read from it:`
  `move or remove that checkout on this machine, so only this machine's records stay there.`
  A checkout elsewhere under the state folder stays allowed.

A base branch this checkout does not have stops the command: `git fetch` first.

The `state.dir` difference and the project folder difference end with the next step:
`Run the review from a checkout on the base branch. A local reviewer reads the checkout at the head, so it cannot finish from there:`
``with one as this machine's engine, set `review.engine` to `self` in `.aidrian.local.json` for this review, and put it back after.``
`A head behind that base merges it first.`
A base whose `.aidrian.json` cannot be read gets no step, since a checkout on it reads no more. The merge guard gives its own recourse.

What to do about the moved state.dir refusal, for a pull request that moves `state.dir` between two folders outside the
repository: it is reviewed from a checkout on the base branch, which
plans the same review of the same head, with the `self` engine in `.aidrian.local.json`. A local reviewer, `codex-local`
(or `auto` with Codex available) or any `exec` reviewer, reads the checkout at the head, so it cannot finish from there.
From that checkout, when the head's committed `state.dir` or project folder differs from the base's, `aidrian pr review`
with such a reviewer returns `incomplete` with `retry_recommended: false` and the same limit, not a step to check out the head.
A head behind a base that moved `state.dir` merges the base first.

The `self` recourse does not apply when `config.json` pins `review.engine`, which wins over the machine's. When the pin,
read from the base branch's config and never the working copy's, resolves to a local reviewer, both messages end instead:
``The base branch's config.json pins `review.engine` to a local reviewer, which reads the checkout at the head, where the hold refuses,``
`so no review finishes on this pull request: the Human merges it in their own shell.`
A base that pins `self` finishes from its own checkout, and `auto` is a local reviewer only when Codex can run on that machine.

Moving a state folder out of the repository: the state folder goes outside every checkout of the repository. A folder
outside them is allowed, inside another repository's checkout, an outer repository that tracks this checkout, or this
repository's separate git dir included. A relative `state.dir` that stays inside the repository lies in the main checkout,
also from a linked worktree.
The pull request that moves it out gets no local record on any checkout, the [merge guard](hooks.md#merge-guard)'s hold
applies with no review record too, and no answer to the merge guard's question waives it, so the Human merges it. With product
feedback on, marking that pull request ready from its own head meets the ready hold's `state_dir` status, so it is marked
ready from a checkout on the base branch or by the Human on the forge. Once it lands, each machine, from a clean checkout on
the base branch, moves its own old folder's contents to the folder `aidrian state` prints, since the guard reads only the
local record and a copy on the pull request's comment does not stand in. The `.gitignore` line for the old folder goes once
every machine has moved.

A command publishes only after the hold. `extend`, `ingest`, and `await-review --request` with no base from the forge keep
their write on this machine, and `waive` refuses without the base.
`attest` and `signoff` hold only when the forge names the base,
so with none they read no comment, keep this machine's record, and publish nothing; `request`, which reads the forge only when
`--head` or `--repo` is missing, keeps that record and publishes nothing too.
Auto-merge and product feedback make the same `state.dir` comparison against the default
branch read from GitHub. The [merge guard](hooks.md#merge-guard) makes all three from local git before it reads the
record, for a merge of this repository: a merge naming its number compares with origin's default branch first, and with
the base the head lookup names once it makes one. With neither ref it makes only the comparison with the checkouts, which needs no base.
It goes on as it would with a read that fails, or no time left.

Each step writes the review's record to the state folder and to one summary comment on the pull request, edited in
place: the rounds, each pass's result per head, the verdicts, the sign-offs, and the overrides used. Another machine
reads it from the comment, and only from a comment whose `author_association` is `OWNER`, `MEMBER`, or `COLLABORATOR`:
a stranger's comment supplies no record, and is never edited. It is the reviewers' word, not proof. What the comment
shows of it depends on the repository ([The posted copy](#the-posted-copy)): every entry's decision, head, and who decided
by role, and on a private repository the text too.
A step run by a non-member edits the summary comment that `gh` user wrote, which still supplies no record.
With no comment of that user's, or when the user cannot be read, it attempts the last member's summary comment, and posts a new one when there is none
or GitHub refuses the edit with a 403; it never edits a non-member's.

The comment carries the record brotli-compressed, in base64, in one `<!-- aidrian-review-state-br:... -->` marker.
The older plain `<!-- aidrian-review-state:... -->` marker is still read. A reader takes the newer of the record
markers on the lines that end the comment, each a line of its own, compressed or plain, and a write by this release
leaves exactly one there: an older release's write keeps the compressed marker and appends a plain one, so a comment it
touched can end with both until the next write here. A marker anywhere else is not read, and free text the summary
shows, such as a waiver's reason, has `<!--` and `-->` escaped, so no text can carry a record of its own.

- **Size.** GitHub refuses a comment past 65,536 characters. Each split review step keeps only the slice results of
  the head's own [split](#split) packing: for each reviewer with slice results in the record, the slices `review.split`
  and the record's halved slices make from the head's diff. A slice result of a packing an earlier fix replaced can
  never count again, so it leaves the record; the live packing's results, its halves, cross passes, and every other
  pass stay, and each round keeps its open findings for the [check at the cap](#extra-rounds). A pass of the current
  plan always stays, whatever its id. Free text the visible summary shows, such as a capture's failure reason, a plan reason, or
  an override, is cut at 300 characters, and the summary lists at most 25 plan reasons.
- **Held.** When a summary with its record would still pass 60,000 characters, the comment keeps the visible summary
  and holds the record back: the line "Record kept locally; too large for a comment" and a
  `<!-- aidrian-review-state-held:<revision> -->` marker with the record's revision. This is the one case where the
  comment carries no record on purpose. On a machine whose record is missing or older than that revision,
  `aidrian pr review` returns `incomplete` with `retry_recommended: false`; `aidrian pr extend`, `aidrian pr attest
  --pass`, `aidrian pr signoff`, and, when `github.extraRounds` is not off, `aidrian pr await-review --request` fail
  with the same reason. None of them starts a new record over the held one. The machine that wrote it goes on, and
  its next write that fits puts the record back in the comment, without the held line. If that machine is gone, the
  Human deletes the review summary comment: the review then restarts from the record of the machine that runs it next,
  or from round 1 when it has none.
- **Minimum version.** Every machine that runs `aidrian pr review`, `pr extend`, or `pr await-review` on a pull
  request whose summary carries the compressed or held marker needs an aidrian release after 0.22.1. An older one
  cannot read either marker: it reads no record from the comment and goes on from its own, as under `review.record:
  "local"`. Its `aidrian pr review` rewrites the comment with that record alone, in the plain marker; its
  `aidrian pr extend` and `aidrian pr await-review` keep the compressed marker and append a plain one, and a reader
  here then takes the newer of the two.

- **Outcome.** Every return of the step writes its status to this machine's record as `outcome`: `{ status, head, at,
  reason, reasons, depth, carried_from, carried_base, settings }`, where `reasons` and `depth`, set only on a `none_needed`, are its
  plan's, which [auto-merge](config.md#when-it-is-on) reads. `settings`, set on every outcome the step writes once it read
  the base, is `{ branch, digest, keys }`: the base branch the step planned under and the SHA-256 digest of that branch's
  `review` group at the tip this checkout had fetched, whole and per key, each object hashed with its keys sorted. It is
  the base's group, not the one in force with the head's additions, which are reviewed as the head's; a carried review's
  is the group its carry was checked under. Auto-merge and the merge guard's unattended route refuse a `received`,
  `none_needed`, or `round_limit` when it has none, or when it differs from what the default branch or the base commit
  on GitHub now, and the review step starts the record over when it differs from what the base holds
  ([Merge trust](#merge-trust)).
  A write outside the step, such as a stop or an error, keeps the `settings` on record. A posted copy that keeps the
  receipt keeps them, so another machine that continues the review from it does not start it over; the redacted copy
  of a public repository does not, so a machine that continues from it reviews the change again. `carried_from` and `carried_base` are set only on a `received` that a
  [clean merge from the base branch](#rounds) carried, or a `round_limit` that a
  catch-up at the round cap carried, and name the head that was reviewed and the base commit merged
  in. The summary comment shows that outcome under **Carried review**, rewritten from the record on every write. The early returns, `none_needed`, `unsatisfied`,
  and `too_large`, write it to the state folder only and post nothing; a `held` return writes nothing. Before any
  reviewer, the plan command, or the bot runs, the step writes `running` for its head, so a merge during the first step
  is refused too. A step that throws after that, such as a plan command that fails, writes `error`, which is not
  finished. A carried `received` runs none of them and writes no `running`: it posts the record, and answers no owed
  review. A merge git cannot read is no error: the step reviews it as before. The
  [merge guard](hooks.md#merge-guard) reads the outcome.
- **Quiet pushes.** A round's `quiet` list holds the heads it moved from on [quiet pushes](#rounds), each `{ from, at }`
  with the time the round was opened on that head. A round without the list never moved.
- **Bot request.** `botRequest` is `{ head, at }`: the head the step last asked the review bot about, so a later
  step on that head waits for the answer and does not ask again ([Rounds](#rounds)). Either call to the bot that posts
  a request records it, for the head the request names (`requested_head` of `aidrian pr await-review`, which a push
  during the wait does not change): when the pull request moved past the step's head before the
  request, the step ends `incomplete` before any reviewer runs, and the newer head is not asked about again.
- **Owed reviews.** `pending` lists the reviews asked for, each `{ id, kind, head, repo, at, by, sent, answered }`;
  one is owed until it is `answered`, and only an answer for its own `repo` counts. `aidrian pr request <PR>` records a
  bot review the Human asked for, the moment they ask, before any review the project requires first. It reads the head
  and the pull request's repository from gh, whose default is the upstream in a fork checkout, unless `--head` and
  `--repo OWNER/NAME` name them; a gate review (`--kind review`) is recorded the same way. `aidrian pr await-review` marks it `sent` when it posts the request, and
  `answered` when the bot's answer arrives (`received`) or is already there (`already_present`), as
  `aidrian pr review --with-bot` does whenever its bot stage holds an answer, a reused one included. A request sent
  is still owed. An answer counts for a request made for its own head, or for an earlier head it descends from
  (`git merge-base --is-ancestor`); time plays no part, so a late answer for an older head never answers a newer head's
  request. When git cannot tell, as for a commit this checkout lacks, only the exact head counts. An `await-review` for
  another repository, through `--repo` or a URL, leaves this repository's record alone. A gate review is
  answered the same way: by an attest of its pull request's repository, or a step on that repository that finishes.
  `aidrian pr request <PR> --kind review` records a review-gate review as dispatched; `aidrian pr attest <PR>`, or a
  step that returns `received` or `none_needed`, answers it. Without `--head <sha>`, `request` reads the head with gh.
  An entry is only ever marked, never removed, and the review step merges in the entries and marks on disk before it
  writes, so a request recorded while a reviewer ran survives the step's write. Both live in the state folder: another
  machine does not see them.
- **Waivers.** `waivers` lists the judge verdicts `aidrian pr extend --judge` and `aidrian pr waive` recorded,
  each `{ head, kind, verdict, reason, judge, at }`,
  where `kind` is `round_cap` and `verdict` is `waive` or `refuse`, and, with `--judge`, `judge_id` and `session`: the
  judge's agent id and the recording session, which auto-merge finds in the dispatch log. `judge` names who ruled, read
  from the agent type of that very dispatch row, so no command names its own judge: `--judge` gives an id and never a
  name. A verdict recorded with no `--judge` may only be a `refuse`, which needs none, since it leaves the guard
  standing; its `judge` says in words that the session recorded it itself. A `waive` with no `--judge` is refused with
  nothing written, since the guard takes a verdict only for a judge the dispatch log shows.
  A `round_limit` or `extension_check` outcome also
  keeps `cap`, what stopped the review (`plugins/aidrian/lib/review/run.mjs` capCause): the open findings by pass and
  stage, whether each is listed, the flows left unsigned, deleted flow tests, failing flow checks, passes that never
  reviewed the head, the bot's own round limit, and the flows the Human signs off with no sign-off kept. Its flows are
  every flow of the plan not all held, whichever stage answers for it. The cause of a reviewed head is kept on its
  round too (`rounds[].cap`), which a later cap on a head no round reviewed reads.
  A head past the cap that holds a result a pass uses, as one `aidrian pr attest` recorded there, is judged by its own results instead.
  That cause is `past_cap`: the step stopped before the flows' checks, so no waiver passes it until a review round, the Human's extra round, runs.
  It replaces the round's, so a later head no pass reviewed inherits no cause, and a waiver refuses that head too.
  A round an older plugin kept no cause for, its `cap` missing altogether, gets one at the next cap, by the same code, and keeps it.
  That cause reads only the results its passes recorded on its head, and a pass with no result there is one that never reviewed the head.
  The record holds none of that round's flow checks, bot limit, or sign-offs, so every flow of the plan reads unsigned.
  It is `reconstructed`, and no waiver passes it until a review round, the Human's extra round, runs.
  A round whose `cap` is another head's, as a `past_cap` cause leaves, is never rebuilt.
  A cause the [proportion stop](#the-proportion-stop) ended on is marked `proportion: true` on the outcome alone: the
  round's copy stays unmarked.
  The posted copy keeps no `cap`,
  on the outcome or a round, and no waiver's `judge_id` and `session`. Each binds to one head and
  one kind. The summary comment shows them under **Merge guard waivers**, each marked an audit entry, not proof; the
  posted copy keeps no `judge_id` or `session`. Of `judge` it keeps the judge's name, where the plan or the config
  defines that reviewer, else a mark of what the entry says: `judge:`, which the line shows as "by a judge", or
  `session:`, which it shows as the words of a verdict no judge ruled. The words themselves are the line's, not the
  copy's, so no copy carries them and a `github.publicText` rule over them withholds nothing of that field; the line
  is still one the comment's own text check drops whole where a rule matches its wording, as it drops any line it
  matches. A verdict an older plugin recorded
  holds neither, and no copy keeps it: its line says nothing of who ruled, rather than crediting a judge that may never
  have.
  A record without the list has none. The [merge guard](hooks.md#merge-guard) and `aidrian pr auto-merge` read them only
  while the team's `github.unattendedWaiver.allow` and this machine's switch are both on, and only once the review bot
  passed the head: [Unattended waiver](config.md#unattended-waiver).
- **Delegations.** `delegations` lists the Human's answers to the merge guard's round-limit question that left the ship
  decision to the session, each recorded with `aidrian pr delegate` as `{ head, kind, answer, issue, url, by, session, at }`,
  where `kind` is `round_cap`, `answer` is `delegate`, and `issue` is the follow-up issue as `<owner>/<name>#<n>`.
  Each binds to one head. The summary comment shows them under **Round limit, left to the session**, each marked an
  audit entry, not proof; except on a private repository read from inside the team, the posted copy leaves out `by`
  and `session` ([The posted copy](#the-posted-copy)). A record without the list has none. The
  [merge guard](hooks.md#merge-guard) takes one for a merge that names its head while every open finding stays low.
- **Substitutes.** `substitutes` lists what stood in for the Human under [full autonomy](config.md#full-autonomy), or
  for the residual and security kinds under [their consent](config.md#the-consent-of-the-residual-and-security-floors),
  each `{ kind, head, flows }` with the fields its kind adds, and bound to one head: `kind` is lowercase letters,
  digits, and dashes, and `flows` names flows by ids the review config accepts. Three floors write one in this release:
  `aidrian pr file-findings` appends the round cap's, `{ kind: "round-cap-filed", head, issue, url, findings, comment,
  by, session, at }`: the follow-up issue as `<owner>/<name>#<n>`, the ids of the findings it files, and the id of the
  pull request comment that names the stand-in ([The round cap floor](config.md#the-round-cap-floor)).
  `aidrian pr file-residuals` appends the residuals', `{ kind: "residual-filed", head, follow_up: { issue, url },
  findings, residuals, record, brief, verdict, verdict_sha256, judge, comment, by, session, at }`:
  `residuals` maps each finding id to the sha256 of its text, `record` and `brief` are sha256 hashes of the record's
  part and of the judge's brief, `verdict` is the judge's final report and `verdict_sha256` its hash as the judge's stop
  row records it, and `judge` is the judge's agent id ([The residual floor](config.md#the-residual-floor)).
  With `--security` it appends one of the same fields with the kind `security-filed`, for the security findings it names
  ([The security floor](config.md#the-security-floor)). A head may hold one of each.
  On every repository, the posted copy leaves out `verdict`, `verdict_sha256`, `judge`, and `session`. Except on a
  private repository read from inside the team, it keeps only `kind`, `head`, `flows`, `issue`, `url`, `findings`,
  `comment`, `follow_up`, `residuals`, `record`, `brief`, and `at`, each in its shape, and leaves out `by`
  ([The posted copy](#the-posted-copy)). A record without the list has none.
  The review step leaves every entry as its writer recorded it, and a write that read an older copy of the record keeps
  every entry another write added since. A newer posted copy this machine adopts takes back what it left out from this
  machine's own record.
  The merge guard and `aidrian pr auto-merge` take a round cap entry only for a merge that names its head, at or after
  the outcome, after reading it again on GitHub.
- **Residual briefs.** `residualBriefs` lists each judge's brief `aidrian pr file-residuals --brief` reserved, `{ head,
  brief, base, decisions, folder, session, at, printed }`: the brief's sha256, the base commit and the digest of its
  decision records the judge reads, the folder they were copied to, the session that reserved it, and when it was printed.
  A head takes one brief, ever, of each kind: an entry of the security floor names its `kind`, `security-filed`, and one
  with none is the residuals'. Every posted copy keeps only `kind`, `head`, and `at` of each, and the command prints no brief
  before the pull request shows its own, so no other machine issues a second one for the head: one that reads the copy
  takes its `residualBriefs` even when its own record is the newer. An entry with no `printed` is a brief nobody saw, as
  after a post that failed, and only its own session may run `--brief` again. Two limits: a comment edit has no
  compare-and-swap, so two machines that reserve within the same seconds may both see their own, and a review step
  another machine started before the post may post its older copy over it.
- **Residual verdicts.** `residualVerdicts` lists what the judge of a head answered, `{ head, judge, report, refused,
  session, at }`, with the `kind` a brief has: its agent id, the sha256 of its final report, and, only when it accepted not every residual, why. The
  second run writes it before it acts on the answer, so a refusal is final for the head whatever the dispatch log later
  holds, and no other judge's report stands there. It stays on this machine: no posted copy holds it.

### Checking Human sign-offs

`aidrian pr signoff-status <n> --head <full-sha> --json` reads only the flow sign-off part of
[merge trust](#merge-trust). Run it in the reviewed project's checkout with the full 40-character lowercase
commit from the review. Unlike the auto-merge gate it checks sign-offs regardless of host, attendance and
merge switches. It neither records approval nor authorizes a merge. It does not check CI or review completion.

The command checks the checkout's origin and any session hold, not cross-project delegation. It combines the
review record's flows for that head with those required by the changed files under both branch policies,
including both paths of a rename. Only the Human's sign-off store supplies approvals.
For each new flow approval, the store keeps the forge host when the same forge read supplies the signed
head and a pull request URL matching the repository and number. If the review trail lacks the policy in an
alternate config folder, that URL still binds the host but only flows the review named can be signed off.
No host is inferred from a remote or added to old entries. For a required flow, an approval on the requested
commit (regardless of hex case) without a host or from another host gives `unverified`. A valid approval on a
different commit leaves the flow `pending`, regardless of host. Malformed evidence remains `unverified`.
This additional check applies only to `signoff-status`, not the merge gate.

| Exit | JSON `signoffs` | Meaning |
| --- | --- | --- |
| 0 | `clear` | No required flow lacks an approval on that exact head. |
| 1 | `pending` | `unsigned` lists the missing flows, `flow` names the first, and `signoffClass` classifies the decision. |
| 3 | `unverified` | `why` describes the uncertainty, such as a moved head, missing review flow list, incomplete policy or unreadable store. |

If either the default or target branch treats any unsigned flow as a security decision, `signoffClass` is `security`.
Both verified answers include `host`, `repo`, `pr`, `head` and `base`. The command rechecks the URL, number,
base branch and commit, and full head before returning either answer. Match all five fields against a fresh
forge view before recommending merge or parking a decision. Discard a stale answer, not unrelated decisions.
Neither a missing answer nor a clean review stands in for `clear`.

### Merge trust

A review counts for a merge only under the review settings it was planned under: the outcome's `settings`
([The record](#the-record)) must name the pull request's base, and its digest must equal the digest of the `review`
group both the default branch and the base commit on GitHub now. This holds a `received` and a `none_needed`, and a
`round_limit` that a judge's waiver or full autonomy's stand-in lets through. A flow, a rule, a reviewer, or any other
`review` key added or changed on either branch since, a feature base whose group is not the default branch's, a record
with no `settings`, as one written before they were recorded, a branch config.json that does not parse, and an error in
either branch's `review` group, which leaves an entry out of what is hashed, each refuse, naming the keys that differ,
until `aidrian pr review` runs again. A feature base and a default branch whose groups differ refuse until they agree,
since a review run again plans under the base's group alone; the refusal says so, before any reason the record gives.
An error is the `review` group's own when the checker that reads the group reported it, whatever its words.
A review run again reuses nothing judged under other settings: a step whose base's settings are not the ones the record's
last outcome names, or that finds a decided outcome, finished or at the round limit, naming none, starts the review over
from an empty record, on another first round, as [a review that started over](#answering-in-the-session) does, and
notes when as `startedOver`. It keeps the revision, the id counter, the owed reviews, full autonomy's stand-ins and
judges' briefs, and the Human's holds: each waiver above `low`, each finding the table or the late-round rule accepted
that only the Human lets merge, and each `fix_now` a residual line of the body accepted, in one `restart+holds` pass
record that no pass runs under, so no attest releases a hold only it keeps and each holds the merge for the Human,
whatever the fresh review finds. Nothing else stays: no pass result, round, sign-off, acceptance, or waiver. A retarget
to another base starts over too, since the settings are the base branch's. A base with no config it can read gives no
settings and starts nothing over, and the gate refuses what is reviewed under it.
Within a review, every pass result, quota stop, dispatch note, and visual capture names the digest it was recorded
under, and a step reuses one only under its own: it drops each other one first, as an older release's or a late attest's,
keeping what it held for the Human in the same `restart+holds` record; a record no step wrote an outcome on, as one an
attest wrote first, keeps what it holds. An agent pass's record command prints `--settings <digest>`, and its findings
file name carries the digest too: an attest of a dispatch from before the settings changed, or before the review started
over, records nothing. A bot answer from before `startedOver` counts for nothing, so the step asks the bot again. A write
that read the record before it started over records nothing, and the step's write that started it over takes from the
file only the owed reviews, the id counter, and the revision. `aidrian pr auto-merge` holds every merge to it, attended
or not; the [merge guard](hooks.md#merge-guard) holds the merges of a session no Human attends.

The record is this machine's word, and a project run's confined session can write it: the state work folders it may
write hold the review records and the dispatch log, and it may post to the pull request as the user. So a merge in a
session no Human attends never rests on the record alone. Such a session is one with an
[unattended mark](handoff.md#the-background-route), a pending or unreadable one included, read by the session id its
host gives, or a project run's driver, by its driver mark ([hooks.md](hooks.md#agent-gates)). For it, `aidrian pr auto-merge` and the [merge guard](hooks.md#merge-guard), on Claude Code and Codex alike,
also ask for two things no such session writes (`plugins/aidrian/lib/review/merge-trust.mjs`); the guard first asks the
team's auto-merge policy of the forge too, as `aidrian pr auto-merge` does. A merge in a session the Human attends
reads nothing more from the forge, except for a judge's verdict. `aidrian pr auto-merge` still refuses there, from the
review record alone, while a bot pass that counts for the head, one a clean base merge carried included, is a settled
bot answer (under [Rounds](#rounds)): the bot never passed that head, so no session merges it unasked. A merge the Human
asks for needs no such gate. For a judge's verdict, under the unattended waiver, the guard and auto-merge read the review
trail for the bot's pass, and the sign-off store, before one stands, attended or not. A judge's verdict at the round cap
([Unattended waiver](config.md#unattended-waiver)) changes only the record's `round_limit` stop: it never stands in for
the review bot, waives only this machine's reviewers' findings of `medium` severity or lower, and stands only once the
bot passed the head, so a waived merge meets both checks below as any other does. The guard reads the review trail once
for both: the waiver's read serves merge trust.

A session proves who it is, or it is one no Human attends. The session id comes from the host's adapter, and a process
whose host variables were unset gives none and is claimed by no adapter; the session controls its own environment, so an
absent variable is no proof of a Human. Such a caller is therefore held as a session with an unreadable mark, and the gate
refuses it for its host, since nothing can deliver the merge guard to a host that cannot be named. It is refused
*before* the checks below, not by them: a hold that names no checkout settles nothing about the bot's verdict or the
Human's sign-offs, so the gate says what it knows and stops, which is the strictest answer available to it.
`aidrian pr auto-merge --standalone` is how a caller that is no agent session says so. It authorizes no merge and lifts
no refusal; it changes the sentence, and it is the seam a later local grant would attach to. The refusal names no
command and no shell: a stop that needs the Human is asked in the session, and this gate has no such question of its own
to name, so it says what is missing and stops. Its sentence describes the answer and nothing about what ran,
and it points at the refusal the answer opens with, which is the one that stopped the merge in every reading: the gate
refuses at the first row that holds, but it goes on to run the checkout and path checks even after a host refusal, which
replace the primary reason with `checks` or `paths`; the same sentence is read among `others` when another row refused
first; and the plain answer prints no field names at all, so no field is named in it. The additional refusals it lists are
refusals and not results, and the claim is scoped to that list rather than to the answer, which also carries the
strategy, the head and the paths a lift let through. An entry's absence there is therefore no evidence either way: a check that ran and found nothing
is absent from the list, as the review record is on a passing record, while a check that cannot tell is left out as
well, which is why the list says of itself that it may not be all (`othersComplete: false`, and "which may not be all"
in the plain answer). Every listed refusal can be resolved while an outsider's comment is still unread or the review of
that head is incomplete, so whoever merges confirms the merge's conditions, and the head, independently of this answer.
The same holds when a `team` or `paths` refusal is the primary one and this row's sentence appears among the others.

**What an identity check here does not establish.** Both the host's mark and the session id are read from the calling
process's environment, which a session controls. An id of the right shape with no mark filed under it therefore reads as
a session a Human attends, on a host that declares the merge guard, and an attended merge asks for no merge trust of
the kind the hold governs — the paragraph below says which limbs those are, and which apply regardless. The
refusals above remove the accidental case - an absent or unreadable identity - and not a forged one, and the host
capability says that such a host delivers the guard, never that the guard ran for this process.
**"An attended merge asks for no merge trust" is true of one limb and not of the check.** What the hold governs is the
ordinary forge-backed part: the bot's pass on the head and the Human's sign-off of each flow that wants one. A settled
bot answer in the review record refuses any session, attended or not, because that answer is the review loop's word
rather than the bot's pass; and the [unattended waiver](config.md#unattended-waiver) path can return an owed sign-off
before the hold is read at all. So a session with no mark is refused by those two as readily as one with a mark.

**The guard receipt, and exactly what it narrows.** A host whose guards are unconditional declares
`capabilities.mergeGuard` and this row reads nothing else of it. A host whose guards are optional cannot declare that at
all, because delivery there turns on the install and on the setup that is running, so for such a host the row asks for
the weaker evidence a guard leaves itself: the [guard receipt](hooks.md#the-guard-receipt), which its adapter declares
with `capabilities.mergeGuardReceipt`. What a receipt claims, and nothing beyond it, is that a guard of this installed
copy, registered by the setup now running, judged a call of this session - or of a descendant whose ancestry walk
finished, since a bridge files such a call under the root session - within ten minutes. It does not claim the guards are
still registered, that they will fire on the next call, or that every call of this session went through one. The row is
answered by that read alone for such a host: only a judged call inside the window lets it pass, and the other four
states - no record, a record of this setup outside the window, a record this setup does not back, and a record the
reader refuses - each refuse, with a sentence of their own, and **none of them may ever be exempted**, however good the
reason. A record this setup does not back says which of four causes applies, because a host restart, a shell opened
before the plugin finished its setup, another setup's record and a guard script edited inside the session are four
different things to fix.

This narrows the host half of the residual above and does not close it: a session that can run a command can write that
file too, since a host service and its shell tool run as one uid, so the receipt is a discipline boundary and not a
security one (`plugins/aidrian/lib/guard-receipt.mjs` records why beside the write). What it buys is that a host whose
guards are conditional must now show a judged call rather than a capability alone, so an install that routes no guard,
a session resumed after a restart without the plugin, and a shell opened before the setup are each refused by evidence
rather than trusted by declaration. What a forged record would buy is one row of this gate; the team's `allow` on both
branches, this machine's own switch, merge trust, the review record, the checks gate, the paths gate and `fromProjects`
each still stand on their own.

**Configured merge, and the sentence to read before switching it on.** A project turns this on with keys it already has
and no new one, and each does a different thing, so a recipe that lists them as one switch misleads:

| Key | Where | What it does |
|---|---|---|
| `options.sessionGuards: true` | the plugin entry in the host's own config | routes the tool guards, which is what lets the host row be answered at all |
| `github.autoMerge.allow` | the project config | the team's half of consent. It counts only when the repository's **default branch and the pull request's base** both set it, read from GitHub, never from the checkout |
| `github.autoMerge.strategy` | the project config | which merge the steps perform. The gate reports a null `strategy` rather than refusing for it, and [`strategy.md`](../plugins/aidrian/skills/pr-merge-when-green/references/strategy.md) then takes the one strategy the forge allows, or, with several, `squash`, then `merge`, then `rebase`. Setting it is how the team chooses rather than inherits that |
| `github.autoMerge: "on"` | the git-ignored machine file | this machine's half. The machine file's word is also the only withdrawal |
| `github.requiredChecks` | the project config, **not** under `autoMerge` | which check conclusions the gate requires. An **empty** list is a refusal, not a free pass: the gate stops on a default branch that names none, because a check that has not registered would read as passed. It also refuses while the checkout's `requiredChecks`, `conditionalChecks` or `ignoreCancelledChecks` differ from the default branch's, since `aidrian pr checks` reads the checkout's (`checksProblems` in `lib/pr-auto-merge.mjs`) |
| `github.autoMerge.includeGuardedPaths` | the project config | whether the `paths` row lets a guarded path through, never a workflow or an action. A policy file needs `includePolicyFiles` with it, committed on the same two branches, and then the `paths` check does let it through, for a merge of this project's own pull request alone: on [a merge from another project](#a-merge-from-another-project) the gate turns that lift off (`!from && includesPolicyFiles`), and the merge guard's own paths check does the same — what still refuses it is the gate's policy checks over the head ([the policy-file floor](config.md#the-policy-file-floor)): a moved config, a changed pointer file, a raised [ceiling key](config.md#ceiling-keys). This key counts only when the repository's **default branch and the pull request's base** both set it, read from GitHub, so a pull request cannot grant itself the lift |
| `github.autoMerge.fromProjects` | the project config | which other repositories' project-run drivers may merge a pull request of this one. The requirement is **both committed branches of the repository being merged into**, its default branch and the pull request's base (`fromProjectsProblems` in `lib/review/from-projects.mjs`); a team that lists the run's repository on the default branch alone is refused at the base of a pull request that targets any other branch, while one based on the default branch reads that same config twice (`base === main ? policy` in `branchPolicies`) and passes |
| `github.autoMerge.unattendedGrant.until` | the project config | **in this release the gate reports it and nothing requires it**: `--check --json` carries it as `unattendedGrant`, and an absent or expired grant stops no merge. A release after this one makes an unattended merge need it, which is why it is worth committing now |

What a configured install rests on falls in
three tiers. Proven against the forge, outside the session's reach: the head sha, the check conclusions, the review
trail, the bot's pass, and the committed keys the gate reads from GitHub — `allow`, the strategy, the check lists,
`includeGuardedPaths` and `fromProjects`, each from the branches the table names and never from this checkout. What is
left in the second tier is the machine switch alone, the one half of consent that lives in a file on this machine. And
accepted, not proven: the host row.
**Which branch each is read from differs, and the table above is the answer rather than one rule for all of them.**
`allow` counts only when the default branch **and** the pull request's base both set it. The strategy and the three
check lists are the **default branch's**, and the checkout's lists must match them, since `aidrian pr checks` reads the
checkout's. None of them is read from the base alone, and none from this working copy.

> Turning configured merge on means the harness stops requiring a person to perform the merge. It does not mean the
> machine can prove the session behaved. The forge-side rows and the committed consent are the real checks; the host row
> is a discipline marker that a session could write for itself.

The second tier is consent and not a boundary: a session can write that file. What narrows that for the machine
switch is the [config guard](hooks.md#agent-gates)'s `machineSwitchWriteDenial`, whose first switch is
`github.autoMerge` itself, and which runs on every tool call of an install that asked for session guards - which is
every configured install. Measured on this branch, for both a file tool and a shell command: a subagent's write of that
switch is refused, and so is the write of a main session the guard **classifies** as unattended, which is the kind of
session a configured merge happens in.
Two things that classification is not. It is not "a guard here blocks nothing": where an install registered its guards,
these writes are refused like any other recognised write, and only a **default** install leaves them unjudged. And it is
not a reading of whether a person is in the room: this guard's classification is the unattended mark the thing that
**started** the session filed, or the started-unattended state read from the continuation store when no mark exists
yet, and nothing else. A driver mark is a different reader, kept separately and read by the merge gate's own hold rather
than by this guard, so the two are not one classification. Either way, walking away from an interactive session with no
mark leaves it classified attended and leaves its own write of the switch allowed. That remaining case is the person
whose consent the file records, and it is also why no body that invites an operator to walk away is delivered here.
Below that switch the committed policy is not this checkout's to change at all, and which branch each key is read from
is the table above rather than one rule: `allow` on the default branch and the base both, the strategy and the check
lists on the default branch.
What this design stops is accidents, drift, and a session whose guards silently went away. Against a session that is
trying to merge something it should not, the host row stops nothing; the review record, the checks, the paths gate and
the committed consent are what stop it.

Two rules hold that containment, and neither may be relaxed without a fresh security pass. The receipt has one reader,
the row above, and nothing else in the harness reads one - not the guards that write it, not the unattended mark, not
merge trust, not the review record. And no host declares `capabilities.judgeDispatch` beside a receipt: all three
stand-in lifts at the round cap route through the judge's host check, which refuses a host that does not declare it, so
declaring both would let one forged record recompose every stand-in at once, with nobody touching the receipt.

A change under `.github/workflows` or `.github/actions`, at the repository root or the project root, never merges
through `aidrian pr auto-merge` while [`github.autoMerge.includeGuardedPaths`](config.md#auto-merge) is on, whoever
attends the session: those files emit the check conclusions the gate's whole verdict is read from, so a pull request
that changes one and merges on the green it wrote for itself would be its own witness. The gate refuses it with one
sentence that names the file, before it reads a single check conclusion, and no key, branch, or lift turns that off.
The merge guard refuses the same change through the same function, for a session no Human attends; an attended
session's own merge reaches no path check there, since an attended merge is answered with no file list read, so for it
the gate is the only check and a Human is present to see the refusal. Every other guarded path the key releases still
merges under it. What this closes is the two folders that define the checks, not the commands those checks run: a change
to the repository root's `package.json` or `scripts/`, which the required jobs execute, passes the `paths` check with
[`includeGuardedPaths`](config.md#auto-merge) on or off, since the guarded set holds the plugin folder's own `scripts/`
and `package.json` and not the repository root's. Neither setting protects that chain; a forge-side rule over those
paths does, and a local check of the validation entry points is a later change.

This machine's consent to merge with nobody there is its own switch alone, `"github": { "autoMerge": { "enabled": true } }`
in `.aidrian.local.json` in the main checkout. The team's [`github.autoMerge.default`](config.md#auto-merge) of `"on"`
opts a machine in only for an attended merge, one no unattended mark stands for, which includes an agent session
nobody marked: it is the team's permission for every machine, and consent an
absent file could supply could not be withdrawn by deleting that file. [`solo`](config.md#solo) supplies it no more
than the default does. So on this path an absent local file is off, one the plugin cannot read is off, one git tracks
is off whatever it holds, and a misspelt switch is unset and so off; and removing the file withdraws the consent for
every later merge. An error in a readable, untracked file withdraws it whenever the error is in the `github` group, and
leaves it as written only where this switch is set explicitly and the error is outside that group: an **unset** switch
reads `off` on any error the file's own check finds, along with the four unattended switches. An error only
`aidrian check` finds, such as a bad `decisions`, leaves every switch as written, since the switches resolve before that
check runs ([the table under Auto-merge](config.md#auto-merge) gives each place and what it adds). So withdrawal is
`enabled: false` or no file, never a typo.

What that switch still is not: the file sits inside the checkout, the main session writes it directly
([the config guard](hooks.md#agent-gates) exempts a main session it classifies as attended, and no other), and it
records no issuer, no
time, and no expiry, so nothing tells a switch the Human wrote from one a session wrote for itself, and nothing makes it
lapse. On OpenCode that guard runs where the install registered its guards and nowhere else: on a default install it
blocks nothing, and on a configured one it refuses the write as on any host ([OpenCode](providers/opencode.md#limits)). Deleting the file is a
withdrawal that holds; the file's presence is not proof of the Human's consent, and no check here reads it as proof.

**The team's committed half.** `github.autoMerge.unattendedGrant.until` is a day the team commits in
`.aidrian/config.json` ([the key](config.md#keys)), read from the forge on the repository's default branch and on the
pull request's base, both, and never from the working copy. `aidrian pr auto-merge --check --json` reports it as
`unattendedGrant`, in one of four states: `granted`, `none`, `lapsed`, or `unreadable`. `none` says the team committed
no grant, which is a different thing from a branch whose `config.json` could not be read: text that does not parse, is
no JSON object, or carries another folder version gives the whole defaults, so every key of that branch reads as unset
although nothing of it was read, and the state is `unreadable`, naming the file and the branch. A branch with no
`config.json` at all has nothing to read, and is `none`. **In this release it is
reported and nothing requires it**; a release after this one makes a merge no Human asks for need it in addition to the
machine's switch, which keeps exactly the scope above and gains nothing from it. `aidrian check` and
`aidrian project preflight` report nothing about it, and not because it does not matter there: neither makes a forge
call, so neither can read what the two branches commit, and a state read off the working copy would come from the one
place that establishes nothing, under a name a reader takes for the committed one.

The grant is a committed value, read from the forge on the default branch and on the pull request's base, so the
harness's own merge route will not place it. `.aidrian/config.json` is a policy file the `paths` check refuses, and
`github.autoMerge.includeGuardedPaths` does not lift that refusal. Where a team commits `includePolicyFiles` with it -
four committed values across those two branches, read from the forge's copies and never from the head, so the pull
request that sets a key is still judged under the old policy - the `paths` check does let the file through, and what
holds the grant there is that `github.autoMerge.unattendedGrant.until` is a [ceiling key](config.md#ceiling-keys): a
head that changes it from the base waits for the Human, with that lift on or off. What all of that constrains is this
merge route. It constrains no push: the user's `gh` token stays readable to a confined session, and a script or `curl`
with it can merge through the API or push another branch outside every hook, an accepted residual only the forge
closes, of which only branch protection with a required review from a second account is proof. The harness reads branch
protection in one place, on the project-run start path, and a team may waive it. So the grant is a review boundary on a
base branch the forge holds behind a required pull request, and on a base the forge holds behind nothing it is worth
exactly what every other check of this gate is worth there.

Such a session merges only one way: `gh pr merge https://<host>/<owner>/<name>/pull/<n> --squash --match-head-commit <the 40-character head>`,
with the team's `github.autoMerge.strategy` as its flag (`--squash` here), since gh refuses a merge with none when it
cannot ask, or the same with an `-R` that names the host, as `aidrian pr auto-merge` prints it. The guard reads the
URL in that one form alone, `https://<host>/<owner>/<name>/pull/<digits>` with an optional trailing slash, each name
of letters, digits, `.`, `_`, and `-`, and an `-R` or `GH_REPO` as `OWNER/NAME`, `HOST/OWNER/NAME`, or
`https://HOST/OWNER/NAME`, and takes the number, the repository, and the host from that one read: gh resolves the pull
request from the decoded path, so a percent escape, a backslash, a dot segment, userinfo, another segment, a query, or
a fragment could make it another than the text shows, and any of those refuses the merge, attended or not. The host is
the one gh takes from a URL: its hostname with no port and a leading lowercase `www.` dropped, so a URL on
`github.com:443` or `www.github.com` names `github.com`. An `-R` or `GH_REPO` host gh may rewrite once or twice, one
with an upper-case letter, a port, or a `www.` in any case, refuses the merge instead. `GH_REPO` is read only where it selects the repository, with
no pull request URL and no `-R`, which gh takes first. Its own
words name the host and the repository: gh resolves a number alone against the checkout's remotes, and a bare `-R owner/name` on a
`GH_HOST` the shell may set out of the guard's sight or on gh's default host. No `gh api` merge, REST or GraphQL, and no
merge tool takes it: `gh api` sends an absolute endpoint to its own host whatever `--hostname` says, routes a path with
a query or fragment after `/merge`, and with `--input` sends a body that may hold no head or another one, and the merge
tool names no host. Its base must require no merge queue, as the review trail's `isMergeQueueEnabled` says: on such a
base gh asks GitHub to merge later, which it may do once the head has moved past the one checked, and a trail that
cannot tell refuses. The guard and `aidrian pr auto-merge` both hold it.

1. **The review bot's verdict, on the forge.** The default branch's `github.reviewer`, read from GitHub, a bot account,
   passed exactly the merge's head: an approving review of that commit, or its own status card saying its code review of
   that full commit completed and found nothing (`has_any_findings` and `has_unresolved_findings` both false), with
   every edit of the card the bot's, its last editor and anyone who deleted an edit from its history included. A card of
   the head with either flag not false is refused with that reason, and no receipt or resolved thread changes that. The
   review loop is looser on one card: with `has_any_findings` true it can settle the head once every bot thread is
   resolved, and, with `has_unresolved_findings` true too, at least one bot thread exists and is resolved and no review
   of the bot's holds a finding in its body alone (a settled bot answer, under [Rounds](#rounds)); its result says the
   Human merges. The refusal here
   says the same only with `has_unresolved_findings` false, since a later review may never clear that flag; with both
   flags true it says to fix the finding and let the bot review the new head, and that refusal comes before the loop's
   Human merge line. Merge trust does not follow the loop because the threads
   it would read over the card are ones a session can resolve by hand. A pull request the bot commented on merges
   unattended once the bot's card of the head reads both flags false. A review of that commit by the bot in any other
   state, a dismissed one included, keeps it off. A clean receipt or a 👍 never counts. The receipt names a 10-hex short commit, which a commit ground to
   share it matches (about 2^40 hashes), and the forge gives no push time of a fast-forward push that would bind it to
   the head: GraphQL's `Commit.pushedDate` is always null and a pull request's commits carry no date. The 👍 names no
   commit, and lands seconds after the receipt, so after a push it answers the head before it. A review list the forge
   gave only in part keeps it off, as a review of the head in another state may lie past it, so `aidrian pr
   auto-merge` and the guard judge the bot alike. A pull request the bot
   passed only with a receipt is the Human's to merge. The check holds whatever the record's outcome: a `none_needed`
   pull request merges unattended only once the bot is requested on it, with `aidrian pr await-review <PR> --request`,
   and has passed. With no bot set, the check is off with no route: a session no Human attends merges nothing, and the
   refusal says to set `github.reviewer` on the default branch, or that the Human merges. One GraphQL call reads it, the
   forge's review trail: the head, the base, the author, the review decision, the head's checks, the first 100 changed
   files, the last 100 reviews, the first 100 conversation comments with their edits, and both branches' pointer file
   and `config.json`, with the default branch's knowledge folder. Only a pointer to another folder reads those over REST
   too. On a real pull request the whole check takes about 1 to 1.5 seconds; a read that runs out of the guard's 4
   seconds refuses, and says one more try is safe.
2. **The Human's sign-offs, from the sign-off store.** `aidrian pr signoff <PR> --flow <id>` also writes the sign-off to
   `$XDG_STATE_HOME/aidrian/signoffs/<owner>/<name>/<PR>.json`, first: a store it cannot write keeps the record unwritten
   too. It keeps the head the Human typed, resolved to its full commit in their checkout, a prefix two commits share
   refused; `--last` keeps the forge's current head. The store is the user's alone (each folder 0700, the file 0600, read
   without following a link). Only a main session the Human attends writes it: the agent gate hook refuses a subagent, a
   session no Human attends, and a project run's driver a write there, the review-signoff rule refuses them the command
   ([hooks.md](hooks.md#bash-rules)), a confined Claude Code session's sandbox denies it to commands and file tools, and
   the project start gate refuses a Codex writable root, `/tmp`, or `$TMPDIR` that reaches it. During a run, a sign-off
   comes from a separate session the Human attends. A merge no Human asks for needs, on exactly its head, a store entry
   for each flow the record names for the Human's sign-off on that head, and for each flow the forge's file list and both
   branches' configs may select, so a record that names none does not lift them; `aidrian pr signoff` takes a sign-off of
   any such flow on the forge's current head:
   - a `signoff: "human"` flow whose `files` match a behaviour file, sorted by the config's `review.ignore` and
     `review.nonBehaviour` as the plan sorts them, or that a plan command, an `exec` reviewer's command, the visual
     review's login or preview command, `added` patterns, or `content` tracing may select, since the merge reads no
     content;
   - any flow whose `tests` match a deleted file;
   - `harness-config` when a changed file is a policy file of aidrian, a file either branch's config was read from, or a
     doc a flow's invariants cite, or one of those commands is set; a policy file or a file a config was read from asks
     none while both branches commit `github.autoMerge.includePolicyFiles` with `includeGuardedPaths`;
   - every such flow when the list is cut short, or holds a rename whose old path cannot be told. A rename whose old
     path is known counts as a deletion of that path and an addition of the new one, in each rule above.
   A sign-off kept from an earlier head ([Sign-off by the Human](#sign-off-by-the-human)) does not count here: the Human
   signs off the head that merges. A sign-off given on another machine is not in this machine's store.

The guard reads the review record bounded for every session: a record file that is a link, a FIFO, has a second hard
link, or is larger than 2 MiB (ten times the largest record in use) reads as no record at once, and each file is parsed
once a call. For a session no Human attends, or a project run's driver, it first checks the pull request's record
files without parsing them, and refuses the merge when one fails those checks, when one belongs to another local
account, or there are more than 8, or more than
8 MiB in all, or a records folder holds more than 20,000 entries or cannot be listed within the hook's time: the
folder, which a confined session may write, is read one entry at a time, so entries planted to fill it never stall
the guard past its hook's time. An attended reader past 20,000 entries reads only the records among the first ones.
That pass sees the folder as it stands before the merge is judged, so the owner is required of **the decision's own
reads** as well: the guard, its unattended trust check and `aidrian pr auto-merge`'s gate hold every record file they
read — the one keyed by repository, the old name beside it, and the ones another repository's owed entries come from —
to this user, judged on the descriptor the file is read from, and the read-only sign-off check does the same. A file
put there or swapped in after the pass is one no check by name can see, and it refuses the merge rather than supplying
it, because **a record refused is not a record absent**: the account that may write that folder could have replaced the
record the merge would have rested on. The merge then waits and the reason names the file. The asymmetry with the
ordinary read is deliberate: a reader that decides from a record takes a file of this user alone, while one that only
reports what it finds asks for no owner, since a state folder written under another user id, as a container run or a
differently owned checkout leaves, would otherwise read as no record for every reader at once.
Attended reads are unchanged: the review step still reads the record's sign-offs, from this machine or the pull
request's comment, and a merge the Human asks for still takes the record's outcome. The trust model's residuals: the
user's gh token stays readable to a confined session, so it can merge through the API outside every hook; a bot whose
own account a session can steer is no second reviewer; and only branch protection with a required review from a second
account is proof.

The agent gate hook holds what an issue session runs with that token by name: it pushes only
`git push origin HEAD:refs/heads/<its branch>`, and runs no tag push, release, workflow dispatch, or raw API write
outside its own pull request and issues ([hooks.md](hooks.md#agent-gates)). A script or program the session runs, or
`curl` with the token, is outside every hook and can still push a tag, cut a release, start a workflow, or push another
branch: that is an accepted residual, which only the forge closes. So `aidrian project preflight` blocks a run whose
default branch asks the signed-in user, administrator or not, for no pull request, or whose tags no tag rule holds that
names every tag, restricts creating and updating one, and that the signed-in user can never bypass, unless the team
sets `projectRun.forgeProtectionAccepted`, which removes that backstop: the hooks alone then hold the token, and a
script the session runs can push to the default branch or a tag. The forge also runs
a branch's own workflow files, with the repository's secrets, on every push: the hook refuses an issue session's push
whose commits change them, release and deploy secrets belong in environments held for a required reviewer who
prevents self-review or is not the signed-in user, never in repository secrets or an open environment a pushed
branch's workflow can read. The preflight counts every other environment as open, one limited to protected branches or
branch patterns too, since a deployment branch rule is no hold against code the run pushes, and every environment,
one held for reviewers too, when the signed-in user is an admin of the repository, or the forge does not say, since an
admin's token can edit an environment's protection rules, so no rule holds it.
`projectRun.forgeProtectionAccepted` waives no secret.
The preflight blocks a run whose workflows see CI secrets,
whatever the token's `workflow` scope, since the workflows already run the branch's own tests, scripts, and build, unless
the team sets `projectRun.workflowSecretsAccepted`, which skips the secrets read whole: it accepts all current and future
workflow secret exposure for project runs, the repository's, its organization's, and every environment's secrets, so a
team sets it only when that is acceptable. A cloud role whose OIDC trust names any ref of the repository,
`repo:<owner>/<name>:*`, is a secret by another name: any pushed branch's workflow can assume it, so its trust names a
protected branch or a held environment.

### A merge from another project

A project run is pinned to one repository, and a merge in a session no Human attends names that repository, or the
guard refuses it. One route crosses it: a project run's driver, held by its driver mark, may merge a pull request of
another repository, such as a fix to the plugin that an app's run found and waits on, when that repository's team grants
it (`plugins/aidrian/lib/review/from-projects.mjs`). Call the run's repository A, its pinned repository read from the
run's ledger, and the pull request's repository B. The merge guard and `aidrian pr auto-merge` take it only when:

- the session is the run's driver, by its driver mark and by custody in the run's ledger now, and its run's main
  checkout is the one its hold names, in the guard and in the gate alike; an issue session, a driver that handed the
  run over, a session with no run, and a session the Human attends get no route, and the gate refuses such a session
  held to one repository a pull request of another, from that repository's checkout, as the guard refuses its merge.
  A driver's hold is pinned by its run's ledger, in the state folder its driver mark names, never by its checkout's
  origin, which may have changed since the run began, and a hold whose ledger cannot be read pins nothing and is refused;
- the merge is `gh pr merge https://<host>/<B>/pull/<n> --squash --match-head-commit <the 40-character head>`, with B's
  `github.autoMerge.strategy` as its flag, or the same with an `-R` that names the host, on a base that requires no
  merge queue, as [Merge trust](#merge-trust) holds every merge no Human attends;
- B is on A's host, and B's default branch and the pull request's base, read from GitHub, both list A in
  [`github.autoMerge.fromProjects`](config.md#auto-merge), by `owner/name` or by the `sha256:` hash of A's lower-cased
  `host/owner/name`, which keeps a private A's name off B's list, though not out of reach of a guess
  ([A hashed fromProjects entry](config.md#a-hashed-fromprojects-entry)). The trust anchor is B's own config on the forge: nothing in A,
  and no file a session of A writes, grants it, and a list on a feature base alone grants nothing. Each file that
  config was read from, the pointer and `config.json`, is a regular file on both branches, by its mode in that branch's
  git tree, read one folder at a time, with no link above it: the forge's file read follows a link inside the
  repository, so a config kept behind one would let a pull request change the list by a path the paths check does not hold.
  The tree's entry must also be the blob of exactly the text read, and a file the read found absent absent from the
  tree, so the mode and the content are one commit's: a branch that moved between the two reads refuses;
- B's default branch sets no `state.dir`, and this machine's review record of the pull request is in B's default state
  folder, `$XDG_STATE_HOME/aidrian/projects/<B's project id>/reviews/`, the folder a checkout of B at its repository's
  root keeps when its origin names B in lower case, or, when that folder holds no record of the pull request, as
  GitHub spells B, read from the pull request's address on the forge. The guard finds it from B's name alone, with no
  checkout, and never reads A's state folder for it: a record of B's pull request there, which a confined session of A
  may write, counts for nothing, and no record in either of B's folders refuses the merge. A record file of the pull
  request's number in both folders refuses it too, since an older finished review in one may stand beside a review still
  owed in the other, and so does a record in the lower-case folder when GitHub's spelling of B cannot be read, and either
  folder that cannot be listed whole, such as one it may not open or one past its cap of entries.

Every other check of an unattended merge then runs against B, as for a merge in B itself: `github.autoMerge.allow` on
both branches, B's required checks and every check of the exact head passed, the paths check with B's project at its
repository's root and B's policy files never lifted, whatever B's `includePolicyFiles` says, so the pull request that
edits `fromProjects` merges only by the Human, the plugin's own release script and release workflow when B is the
plugin's repository, even where B sets `includeGuardedPaths`, since both reach the release job's write token, the gh
user's own pull request, no outsider's comment, no changes requested, the review bot's verdict on exactly the head,
B's review record as `aidrian pr auto-merge` decides it, so a `none_needed` review stands only where B's
`unreviewedPaths` lets it and an accepted residual above low waits for the Human, in the guard as in the gate,
the Human's sign-offs from the store under B's name, product feedback from B's state folder under B's team switch
alone, and a merge that names its number and full head, with no `--auto` and no GraphQL.
No judge's verdict at the round cap stands for it: the waiver's switches and budget are another repository's.
No closing-word check holds it: the pull request is of no issue of the run, so its closing words are B's own.
B's `includeGuardedPaths` still lifts B's other guarded paths for a listed project's driver, so it may merge a change
to B's hooks and merge guard, though never to one of B's workflows or actions, which no lift releases on any route: a
team lists only projects it trusts to change those paths.

The machine's switch is A's: the run's main checkout's `github.autoMerge`, which must be set on there. Unset is off on
this route, since the team default read with it is B's, and B's team never opts this machine in. The guard has
no deterministic way to find B's checkout on this machine: no file maps a repository to its checkouts, the state
folder's name is a hash of the origin URL, and a session could make a checkout of its own that names B. So the Human's
consent on this machine is the switch that already lets the run merge unattended, and B's team list is the consent of
B. `aidrian pr auto-merge` runs from a checkout of B, as `aidrian pr checks -R` needs, and its `checks` row still holds
that checkout's lists to B's default branch. Residuals: a checkout of B whose origin spells B neither in lower case
nor as GitHub does keeps its records in a folder the route never reads, so it refuses, and its deny names the two
origins that work; the driver runs outside any sandbox, so, as for any merge here, only the forge's branch
protection proves a review; and with no closing-word check on the route, the target pull request's text that pairs a
closing word with one of the run's tracker keys could move a run issue if the tracker's forge integration covers the
target.

### Finding ids

Every finding a pass records, a repeat a reviewer returned as already ruled included, gets an id, `R<round>-<n>`: the
round it was first recorded in, and `<n>` from one counter the record keeps for the pull request (`idCounter`), never
reset and never reused, so no two findings of a pull request share an id. With each id the engine mints, it sets a
mint mark of 8 hex digits from its random source, kept beside the id wherever the finding is listed. An id or a mark a
reviewer or a findings file prints is never taken as its id unchecked. A finding reported again keeps its id and its
marks: by the id it returns, by its title and file among the entries its pass was listed, or by its title and file in
the pass's last list ([The finding index](#finding-ids), below); any other finding takes a new one. A ruling names the finding it repeats by
`ruled_id`, a closed one only when no other has that title and file, and every [hold](#accepted-residuals-against-decisions) keys on that id, never on a title, so a record
that holds no text loosens no hold. A finding's `file` is kept only as a path of at most 300 characters that git tracks
at the reviewed head, and its `line` only as a positive line number within that file; otherwise neither is recorded,
the finding keeps its id, and the pass's `dropped` notes name the id, never the value. A check that cannot run, as on a
checkout without the reviewed head, records neither. The looping signal at the [round cap](#extra-rounds) matches by
id, by place, by title where both titles are held, or by body in the same file in the review step's own rounds, and its
reason names the id, never the title.

A step marks the record as floored before it mints an id, and notes on `dispatched`, for each agent pass, its stage,
whether the plan requires the security reviewer for it, the delta base its input named, and the ids it listed.
`aidrian pr attest` mints ids only into a floored record, for a pass the step dispatched: elsewhere a repeat keeps its
id, the rest are stored without one, and the next step gives them theirs.

**The finding index.** The record keeps one index of findings, keyed by id, beside the passes, for the life of the pull
request: each finding's title, place, and axes, its outcome ([Findings one by one](#findings-one-by-one)), the pass,
stage, and reviewer that recorded it, `placed`, the head that recorded its file and line, in any state, where every
later write checks them again, `seen`, the head that last recorded it open or accepted, where a closing range starts,
its security mark, which never clears, and, once closed, `closed_in`.
A ruling whose `ruled_id` names an entry that is open or accepted, by its id or an alias a fresh id left, takes no
entry of its own, with or without its `already_ruled` text, which a private copy can withhold.
That entry is the finding, so the index, the findings table, and its count hold each finding once.
A ruling that names nothing, or only a closed entry, gets its own.
A record an earlier release wrote gets an entry for each id it holds on its first write, rulings after every listing.
A pass's list still holds each of its findings in full; a re-recorded list and a pruned pass delete no entry.

- *Listing.* Each open entry is listed to one pass of the head's plan: the pass that recorded it, while that pass is in
  the plan and still holds its file, has no file list, or lists the entry's id in its latest result, and always for an
  entry with no file; else one pass of the same reviewer and stage whose files hold it, so a cut that moves, or a slice
  that runs as two halves, hands the entry on with its id; else no pass. No entry is listed to two passes. A pass's
  `priorFindings` carry the entries listed to it, each with its id; every other finding they show, such as one of its
  own last list that closed or was handed to another pass, carries no id.
- *A returned id.* An `id` a finding returns counts only when it is exactly `R<digits>-<digits>`, names an entry that
  same pass's input listed, and that entry is still open. Any other value is read as no id, kept off the record, and,
  when it reads like an id, as ` r1-2` or `R1-2x`, named in the pass's `dropped` notes by the finding's own id, never by the value.
  The `id` of a finding that holds the merge, on a listing as `fixed`, asks for a release instead ([The reviewer's axes](#the-reviewers-axes)).
  A label of the reviewer's own, such as `missing-qualifier`, gets no note. The finding is kept either way.
  An exec reviewer's `id` that is not a string at all, as `7`, breaks its schema.
  Its intake notes that as `findings[<i>].id is not a string`. A finding with
  no valid id takes the id of an entry its input listed with the same title and file, then of an open entry listed to
  no pass whose pass left the plan, and the first pass to claim such an entry keeps it.
- *Omission.* An entry any pass of the head's plan lists in its result for the head is held. Any other open entry
  listed to a pass closes as `not_reported` only when that pass has a result for the head that lists findings and does
  not hold it, at the first step where every pass of its stage has a result for the head;
  an entry listed to no pass closes there when no pass holds it, and one whose stage the plan no longer has, once every
  stage has its results. A finding the pass returned as already ruled is `accepted`, not left out. An entry this machine
  holds no text for is never closed by omission, and a step that stops on an open, blocking finding with no text closes
  nothing.
- *No reopening.* An id closed as `fixed` or `not_reported` is final: a finding reported after it, by id or by title and
  file, is a new finding with a new id. The looping signal still ties the two, by place, by title, or, in the
  review step's own rounds, by body.
- *Closing range.* A closed entry gets `closed_in: { from, to }`, two full SHAs: `to` is the head of the result that
  closed it, and `from` the head that last recorded it open or accepted when that is an ancestor of `to`, else the
  merge base. A fix in a quiet push gets that push alone, and a rebased head gets a range git can show. An entry closed
  as `fixed` or `not_reported` posts no title on any repository.
- *Two writers.* A step writes the record whole under local cooperative locks, and each write keeps what a write it did not read made in
  the index, as it merges `pending`: before every write, from this machine's record on disk, and, whatever
  `review.publish.inline` says, from the pull request's posted record, read again just before a finished step or a clean
  merge's carry posts anything or saves its outcome. When that read fails, the step publishes no summary, so the posted
  record stays as it was, a `received` is saved as the retry (`incomplete` with `retry_recommended`, the reason naming
  the failed read), and `summary_error` says so. For an id
  both hold as one finding (no two different mint marks), the security mark, which only widens, is kept, a `fixed` or
  `not_reported` state, with its `closed_in`, wins over one that is not, and a post another write mapped (`reviewId`,
  `commentId`, or `fallbackId`) is kept where this write maps none, and so is each reply another write set aside in
  `earlier` when the finding [opened again](#replies), each unless this step deleted that comment or found it gone.
  On the same root thread, the engine's resolve another write recorded (`resolved` with `resolvedByEngine`) is kept
  too, since the thread read shows a resolved thread and never who resolved it; one of a closing this write set aside in
  `earlier` is not. So two machines stepping at once never give one finding a second thread, never drop a security
  mark, never take an earlier closing's reply for a new one, never leave a reopened finding's thread resolved, and a
  closed id never comes back as open. An id only one write holds stays that write's. A posted record that is not
  private by the step's reading is never built on ([The posted copy](#the-posted-copy)): from it the step takes only
  what a restart takes, the security mark, the posts, and the engine's resolve of a finding this machine recorded, by
  its id and mint mark, and never a closed state.
- *A command while a step runs.* Every write of the record, the step's and each command's, first reads this machine's
  record file again (`plugins/aidrian/lib/review/state.mjs` writeState).
  Another write landed there since its own read when that file, the repository's own record file, is not as the writer
  read it, or last wrote it, by the observed values, whatever revision the pull request's posted copy or an
  old-name record merged into its state gave the record it builds on.
  It must continue the review read, by its first round, as the writer does; a record read with no round yet is
  continued by any, so a write during the first round counts, and a writer that started another review takes nothing.
  The writer then takes that write in by the merge two record files get above, with its own record as the base, so its
  independent changes stand: the Human entries, the owed entries, each independently changed pass, each finding index entry
  it lacks, what the index merge above keeps, and the higher id counter and revision, the floor of its own write.
  Each pass is indivisible evidence. Its opening value, candidate value and latest disk value are compared:
  independent changes survive, identical changes coalesce, and divergent changes to the same pass, including a deletion
  against a replacement, refuse before writing, regardless of timestamp. Without an opening snapshot, a conflicting
  replacement refuses too. A release of a held finding stays on its index entry (`released`, on this machine alone, with the
  `at` of each result that held it), so a step that read the record before the release takes it in: every copy of the
  hold goes. A stale writer that also replaced or deleted that pass retries from a fresh read rather than overwriting
  the release. A result the release did not read
  that reports the finding voids the release, so the hold stays until the next one.
  A pass in the record it read that it dropped, such as a slice of a replaced packing, is not
  taken back. The extension checks are the one exception to that merge, when the file's are not the ones the writer
  read. The review step's write keeps the file's whole, so a judge's verdict or the Human's answer recorded meanwhile
  stands over the step's own change, such as reading a check again on a new head; so does a command that did not change
  them, as an attest. A command that did change them, such as `aidrian pr extend` recording a judge's verdict or the
  Human's answer, writes nothing: it exits non-zero, saying the record changed while it ran and to run it again on the
  current record, and it prints no `recorded` and logs no entry to the dispatch log. `aidrian pr await-review` logs
  the bot's extension changes only once the record holding them is written, so a refused write logs none.
  So an `aidrian pr attest`, `aidrian pr signoff`, or `aidrian pr extend` that lands during a step of several minutes,
  such as a visual capture, is in the record after the step, with its findings.
  The review step sets its outcome from that same read, after the merge and before the write: when the merge took a
  pass result or the file's extension checks, which the step decided without, it saves no finished outcome and
  returns `incomplete` with `retry_recommended` and `recorded_meanwhile` (the passes, and `extensions`), so no merge
  counts it as finished and no owed review is answered by it, and the next step decides from the record with them,
  reading the checks again from it.
  A `received` outcome is checked once more against the passes' counts after the write normalizes the record: a
  security mark merged in from the posted copy or from this machine's record, on a reviewed head or a clean merge
  that carries a review, can make a finding the step accepted block again and raise its pass's `open` count. A clean
  merge's carry ends as every finished step does: it reads the posted copy again, sweeps, and normalizes the record
  before it answers any thread, so a finding a mark opened again is never answered as accepted.
  When a pass of the plan then holds a blocking finding in the record, judged by the record's own count, including a
  result reused from an earlier head, which the step no longer reuses once its count is above 0, the step saves the
  same retry, with those passes as `recorded_meanwhile`, never `received` beside an open finding.
  Limits stay, each failing closed. The round evidence the step derived before its save (a round's open findings
  and the cap's cause) is saved beside that retry until the next step on that head derives it again. A finding the
  step closed as not reported while a concurrent `aidrian pr attest` reported it again keeps its closed index entry
  beside the open finding in the pass when the changes affect different passes.
  A write with no other write since its read writes what it holds.
  The lock covers the latest local read, legacy and owed-source merge, final decision and persistence. All required
  paths are discovered before acquisition and relisted inside; a new path asks for a retry, never a nested out-of-order
  lock. Locks wait up to five seconds per file. Forge and reviewer work stay outside. Snapshots come from the exact
  opening reads, including absent files and memoized reads, and add no fields to the saved schema.
  Authority decisions such as signoffs and waivers also refuse when the local evidence they judged changed.
  A signoff checks its flow's pass evidence and the review's eligibility; waivers, extensions and filings check
  their review's eligibility without treating persistence stamps or unrelated signoff audit entries as changed evidence.
  Their opening owed-entry snapshot merges the exact opening local pending list, even when a newer posted copy wins,
  then includes preexisting entries held in other repository records, just as the caller and locked write do.
  Adoption of those same entries asks for no retry; a changed local or foreign owed source still does.
  Ordinary extension Human answers and non-judge verdicts retain that opening local pending list too, not only
  judge landing, delegation and waiver commands.
  Reusing observed source text never replaces the filesystem-version memo: an unchanged version is read and parsed
  once during a memoized check, and a new version is read again.
  The protected companion is written first, then the review record, adopted-source marks and legacy cleanup.
  Semantic refusal writes neither record nor companion. An I/O failure after a write is not rolled back: these
  multi-file writes are not crash-atomic. Locks coordinate local cooperating writers, not another machine or an older
  plugin. Two independent passes that mint one id for different findings still keep the first index entry the writer holds.

### The posted copy

A plain `aidrian pr attest` that neither answers nor adopts an obligation writes its gate attestation alone. It does
not advance the detailed record's revision or time, so it cannot make stale local findings outrank a newer posted copy.
Its adoption preview is scoped to the requested repository as the writer is, including an unnamed origin legacy record.

The summary comment never carries the record itself: it carries a copy for the pull request, and the state folder
keeps everything. The visible lines are rendered from that copy, so a line shows nothing the copy lacks, and every
write rewrites every block the record feeds; only the status, the plan line and its reasons, the engine, and the flows,
which the review step alone writes, are kept from the comment.

- **Private** means the write read the repository's visibility through the forge as exactly `PRIVATE`, for a pull
  request from inside the team. `INTERNAL`, any other answer, a failed read, and a pull request from outside are not
  private. (The visual capture's [attach mode](#visual-review) reads `INTERNAL` as private for its uploads; finding
  text takes the stricter reading.) On a private repository the copy is the whole record, less every string the text
  checks withhold, and every collaborator, the edit history, and a later visibility change see it: a repository made
  public later shows what was posted while it read `PRIVATE`. `review.record: "local"` keeps the record's text off the
  pull request altogether.
  A dispute's `support` receipt posts whole and unchanged or not at all: any nested key, member or value removed by
  filtering omits the entire receipt, even if the remaining object would look valid.
  A finding's `cites` whose text a check withholds posts as `"withheld"`, and the copy that is not private always posts
  that word: each copy says a finding cites a rule, never which, so a machine that builds on it never reads a cited low
  as a dropped one a body line clears ([Findings one by one](#findings-one-by-one)). Only a finding's own `cites` key,
  and a pass result's `exec` tag, skip the text checks that read a key as a name; the same word elsewhere, such as a
  flow named `cites` or `exec` under `signoffs`, is checked as any other name.
  The same goes for values: a finding's own `accepted_by`, `state`, and `from` skip the text checks when they hold
  one of the words the engine writes there (such as `residual`), so a text rule never strips the mark that made a
  pass's open count 0. The same word in a title, a body, a path, or any other field is still checked, and so are the
  words a project's disposition table names.
- **Not private.** The copy holds only the engine's own keys, each value only when it has the shape of its key (a SHA,
  a date, a count, a word the engine defines, a defined name, a tracked path): no title, body, evidence, reason, note,
  or person's name. Without text, the waived-repeat lines show the count, the id, the file, and the severity; an Extra
  rounds line shows the status, who decided, and its red flags by name; a waiver line shows its kind, head, verdict,
  and judge; a delegation line shows its head and the follow-up issue's reference and URL; and the outside evidence, overrides, quota, and visual lines show no reason and no person. A security
  finding has no file or line there ([Reviewers](#reviewers)), and a verdict posts no evidence and no reason. A judge's ruling keeps
  `judge:<name>` for a name the plan or config defines, else `judge:` alone, so it never reads as the Human's. This
  copy is for display: no machine builds its record on it (A second machine, below). It never includes a dispute's
  `support` receipt, in the encoded record or its rendered lines.
- **Text checks.** Every string that may be posted is checked first, on its text with whitespace runs collapsed and on
  a decoded copy, and a hit withholds it and never fails the step: token-shaped strings and local paths always (in the
  context the product feedback post uses, with the product-access terms and values), and the base branch's and the
  checkout's `github.publicText.patterns` and the private words of `.banned-terms.local`. They fail closed: a search that
  runs out of time or does not compile, a spent budget (200 ms a search, 10 s a write), a private-words copy that cannot
  be read, or a knowledge index or product-access doc that cannot be read withholds. When a check could not run that
  way, for the copy or its visible lines, the write holds the record instead of posting a copy: its held line says a
  text check could not run on the machine that wrote it, naming no word, pattern, or list, and another machine is told
  the same. A check that fails only for a residual row withholds that row's text and holds nothing. What reports it says only `text
  withheld`, with a count, never the word, its pattern, or its list. The findings a step hands the session to fix keep
  their text; the residual rows the session copies into the pull request body pass the same decision, every string of
  a row included, and name a withheld finding by its id alone.
- **Escaping.** The final body is escaped before it posts, code spans included: a zero-width space after each `@`,
  `<!--` and `-->` escaped, and a line that starts with `/` neutralized. The engine's marker lines are added after it,
  and the 60,000-character budget measures the escaped body.
- **A second machine.** A machine whose own record is older than the copy, or that has none, reads the copy by the
  repository's visibility, in the same reading a write posts by.
  - *Private.* The machine builds on the copy, and keeps what its own record holds: a finding's text, place, and
    security mark by its id and mint mark together, an index entry's fields, its recording reviewer included, from its
    own index entry, and a string outside a finding by its entry's head and time. A closed entry takes no finding's body
    or evidence. A round's finding fills from the same round of this machine's record (its head and date) alone, so it
    gets back its own excerpt, and a pass's finding never fills from a round. A looping evidence entry that a copy which
    is not private left out never comes back. A restarted record that reuses an id, or another machine that minted the same id, gets none of it.
    A private copy still passes the text checks, and a slice's contracts and cross-slice notes post whole or not at
    all: a pass whose holds or not_affected verdict lost its evidence, or a slice that lost its report, and that this
    machine's own same-head result does not fill, is not counted as finished, so it runs again here. Missing verdict
    fields fill only when both copies explicitly hold the same nonempty string recording id on that same-head pass,
    and the flow/invariant/verdict identity occurs exactly once on each side. Missing, invalid or different recording
    ids cannot borrow an older attestation's citations. This restriction does not change restoration of unrelated
    reports or require local evidence for fully available remote verdicts. Duplicate identities on either side leave
    missing citations unavailable: array position, order and a first
    matching occurrence cannot identify withheld evidence. Surviving remote citations are never overwritten.
    Fully available duplicate verdicts remain usable; another available backer cannot replace an ambiguous mandatory
    backer. A
    missing `support` receipt is never filled from an older local completion. Intact provenance with fully restored
    eligible citation evidence can preserve a completed ruling; incomplete evidence or provenance cannot, and a
    subsequent attest with a remaining violation reopens the outcome. A
    finding it gets no text for is marked adopted, on this machine's record only, until this machine records a fresh
    report of it. Adopting a copy never clears a security mark, and every write stores the mark on each twin the record
    at hand ties. A review step whose record holds an open, blocking finding with no text stops as `incomplete` with
    `retry_recommended: false` before it runs a reviewer, and this machine's merge guard keeps refusing the head: the
    review goes on on the machine that recorded the finding. If that machine is gone, the Human deletes the review
    summary comment and this machine's record file, which the stop names, and the review restarts from round 1: a
    command that wrote the adopted record, such as `aidrian pr extend`, keeps the finding in that file. No other
    command fails for a missing text.
  - *Not private.* The machine never builds on the copy. When the copy holds an open, blocking finding of a pass its
    own plan still names (`planNote.current`) that this machine's record does not hold by id and mint mark, the
    machine holds, as for a held record: the review step returns `incomplete` with `retry_recommended: false`, notes
    the stop on its own record so its merge guard keeps refusing the head, and every record command refuses, each
    naming the finding and the machine that wrote the copy's revision. If that machine is gone, the Human deletes the
    review summary comment, and the review restarts from this machine's record, or from round 1 with none. Otherwise
    the machine restarts from its own record, or an empty one, with three floors from the copy: the round count, as the
    copy's later rounds by head and time alone, so the round cap counts every round either machine spent, the id
    counter, so no id is minted twice, and the heads a residual judge's brief was issued for, so a head takes one. It takes the copy's revision, so its next write is the newer record, and the
    security mark of each finding of its own the copy marks. Nothing else of the copy is taken: every pass with no
    result of this machine's runs again.

With `review.record: "local"` in config.json, the record is written to the state folder only: nothing is posted or
edited on the pull request, the visual captures comment included, and the record is read back from the state folder alone. Another machine then cannot
see it or resume the review; it starts a record of its own.

## Publishing

`review.publish` in config.json, read from the base branch as `review.record` is, decides what the summary comment
shows of the findings ([config](config.md#keys)):

```json
"review": { "publish": { "summary": "findings", "publicSecurity": "counts" } }
```

- `summary: "counts"`, the default, is the comment as it was: each pass's counts. `"findings"` adds a **Findings**
  table, rendered from the posted copy's finding index: each finding's id, location, severity, disposition, and
  outcome, `open`, `fixed in <range>`, `not reported again in <range>`, or `accepted as <disposition>`, and no finding
  text on any repository. It holds at most 40 rows, blocking findings first, then by severity; one line counts the rest.
  A closing range is a link to the forge's compare view, built only from two full SHAs and the repository the forge
  names, else the two short SHAs as text. A location shows only for a file git tracks at the finding's head, or the
  pull request's diff names, and a line within it. Every cell goes through one encoder: one line, with table, Markdown,
  and HTML characters escaped, and links and `owner/repo#n` references neutralized. The record still fits the comment or
  is held, as before.
- `publicSecurity: "counts"`, the default: on a repository that does not read as private, a security finding
  ([Reviewers](#reviewers)), and its twin, shows only in a count while it is open; once closed, its row holds its id,
  severity, outcome, and closing range only. Its title, body, file, and line are in no post and not in the posted copy
  of the record, on any later step, and its residual row in a step's result is named by id, with no title, and anchors
  nothing. `"full"` posts a security finding's location and disposition as any other finding's, gives its residual
  row its file and line, and gives it an [inline](#inline-reviews) thread or review body line with its id, severity,
  location, and `text withheld`: never its title, body, evidence, or reason, in a post, the posted copy, or a residual row.
- `inline: true` posts each step's new blocking findings on the diff ([Inline reviews](#inline-reviews), below).
  `replies: true`, the default, then answers each finding's thread once it closes ([Replies](#replies), below);
  `false` posts no reply and resolves nothing.
- `review.record: "local"` posts nothing, whatever `review.publish` says; the [delete](#inline-reviews) of the engine's own
  comment for a security finding still runs.
- `.aidrian.local.json` may set only `summary: "counts"` and `inline: false`, which post less. Any other key or value
  there, `publicSecurity: "full"` included, is a config error, and the team's value stays.
- The `pr-review` skill posts no comment of its own, so this summary comment is the one a reader looks at on the pull
  request. The skill's finding text stays in its manifest and its report in chat. It never asks the review bot: while
  the default branch's `github.reviewer` names one, its plan and each round's report, a reused one included, say in one
  line that the `pr-review-loop` skill with `--await-codex` owns the bot's pass, so a round of local agents never reads
  as the whole review.

**How the posts look.** Every post shows a severity as one badge, an emoji and a priority from one table
(`lib/review/findings.mjs` `severityBadge`): `🔴 P0` critical, `🟠 P1` high, `🟡 P2` medium, `🟢 P3` low, and `⚪`
with the word for any other. A finding's thread or section opens with its attribution line, then the badge, the word, and
its place in bold, such as `` **🟠 P1 · high** · `src/a.js:2` ``, then the reviewer's title and body, quoted. The summary
comment's header carries a status emoji, `### 🛠️ Review: fix_required` (✅ received or none needed, 🛠️ a fix to make, ⏸️
a wait on a person or a step, ⚠️ an error or a timeout, ℹ️ any other), the **Findings** table shows the badge in its
Severity column, and the quota stops, waived repeats, carried review, extra rounds, waivers, delegations, overrides,
and the citation note sit in one collapsed **Details** block below the pass table; a text check that refuses either of
its two tag lines drops both, and the sections show unwrapped. Only the look changed: the marker lines, the attribution
line, the plan lines, and the record markers are read as before, so a post in the earlier layout, with
`### Review: <status>` and a bold severity word, still parses, and the next write to a summary comment gives it the new one.

**What counts as private.** The table reads the repository as private only on an exact `PRIVATE` reading of its
visibility in that step, for a pull request from inside the team; `INTERNAL`, any other value, and a failed read are not
private. (The visual capture's attach mode reads `INTERNAL` as private for its uploads.) A repository made public later
shows what was posted while it read `PRIVATE`. For a repository that may go public, set `summary: "counts"` and
`inline: false`, and `review.record: "local"` to keep the record's text off the pull request.

On a repository that is not private, finding text stays on the machine that recorded it: a review with an open,
blocking finding goes on only on that machine ([The posted copy](#the-posted-copy), A second machine).

### Inline reviews

With `review.publish.inline: true`, a step that hands findings back as open (`fix_required`, or the cap in its place)
posts one review on its head, always a plain comment that neither approves nor requests changes, and its result says
what went where (`inline_review`).

Beside the review bot (one live run, November 2026), the bot leaves the engine's threads alone: it does not reply in
them, react to them, resolve them, or count them in its status card. So the engine's reply, resolve, and unresolve below
run as they would without it. The bot does open its own thread for a problem the engine already posted, often on the
same line, and `pr-review-loop` answers that thread as any bot comment while the engine answers its own.

On a public repository (one live run, November 2026), [the delete](#inline-reviews) removes the thread whole: the
comment and its reply return not found, the thread is gone from the pull request's threads, and the empty review that
held the reply is gone from its reviews and timeline, with no placeholder for the deleted comment. What stays is the
finding's id, severity, and place: in the review body's line for it ("on the diff at `<path>:<line>`"), and in the
summary comment's edit history, whose earlier versions show the finding's row from before it was a security finding.
Neither holds the finding's title or body, but a notification email the forge already sent does.

- **What gets a thread.** Each blocking finding with no post yet that sits on an added line of the diff from the merge
  base to the head, read with renames as the forge shows them (an unchanged line of a moved file is no added line), at a
  file and line that pass the file and line check there and whose path the text checks pass, gets an inline comment: at most 25, the
  most severe first. The rest are listed in the review body by id alone, and get their thread from a later review while
  they still block. Any other blocking finding goes in the review body, its location printed only
  from a file and line that pass that check and a path the text checks pass. A finding posted once, in a thread, a
  review body, or a fallback comment, is never posted again, but for the other findings of a fallback comment the
  delete below removed: its index entry keeps `thread`, the forge's ids alone (`{ reviewId, commentId }`, or
  `{ fallbackId }`), and the posted record still holds no finding text. A finding that gets a thread is listed in the
  review body too, by id and place ("on the diff at `<path>:<line>`"); `inline_review.threads` names those, and
  `inline_review.in_body` only the findings whose post is the body itself. A step with nothing new to post returns no
  `inline_review` field.
- **Security findings.** On a repository that does not read as `PRIVATE`, a security finding and its twin are read by
  the same reading the posted record takes. Under `publicSecurity: "counts"` they get no thread and no line in a review
  body. Under `"full"` they get one, holding the id, the severity, the location, and `text withheld`, never the text.
- **Text.** On a pull request from outside the team, or where a text check withholds a finding's title or body, its
  post holds the id, the severity, and `text withheld`. A title is capped at 200 characters, a body at 2,000, and a review
  body or fallback comment at 60,000, before escaping, each cut counted in one line. The escaped body is checked against
  the forge's longest body (65,536 characters on GitHub), and a finding that no longer fits is listed by id and posted by
  a later step. Each line that lists leftover findings names at most 20 ids and counts the rest, so it never crowds
  every finding out of a post.
- **Escaping.** Every line of every post is escaped as the summary is, with no line exempt. In reviewer text every link
  is made inert before the escaping, whatever its form (an inline link, a reference definition, an autolink, an HTML
  anchor, a protocol-relative target, one slash or a backslash after the scheme), so an at-sign in a link target is
  escaped too; then each line is quoted. A fence opener on any line, after any quote or list prefix, keeps its info
  string only when that is a plain language name other than `suggestion`, so a `suggestion` fence in any case, at any
  length, quoted, or spelled with a character reference posts as a plain fence, and the forge offers no change to apply.
- **Markers.** Every inline comment starts with `<!-- aidrian-review-finding:<id> -->`, and a review body or fallback
  comment with the marker line of each finding it lists; then comes the visible line `aidrian review, finding <id>`. The
  id is read from the finding index, never from a reviewer's output, and the marker lines are added after the escaping,
  so a marker line in reviewer text is escaped and never read. Only that fixed layout is read.
- **The counter floor.** Every step whose record is posted reads the pull request's comments, reviews, and review
  comments once, and raises the id counter past the highest id among the markers of members of the repository, so an id
  a restarted record forgot is never minted again. A marker whose round has more than three digits or whose number has
  more than six is ignored. At the counter's limit, a step that may mint, one with a pass still to run on its head or a
  finding stored with no id, stops as `incomplete` before any reviewer runs, rather than mint past those digits; its
  reason says whether a member's marker or the review's own ids raised the counter there. A step whose every pass has
  its result on the head mints nothing and goes on. The read fails closed:
  when it fails or is read only in part before the record's first id, the step mints no id and says so (`ids_unminted`),
  and `aidrian pr attest` stores none; on a later step it posts no review. A finding with no post whose marker a member's
  post already carries takes a fresh id first; the fresh id keeps every engine key, the security mark among them, and
  lists the old id in `aliases`, so a hold or a waiver that names the old id still applies.
- **The fallback.** A review the forge refuses, such as for a line outside its diff, is posted once as one conversation
  comment with the same content (`inline_review.refused`). A fallback that fails, or a review whose post fails, leaves
  its findings unposted (`unposted`), and the next step tries again.
- **The engine's posts in the loop.** Every step whose record is posted, whatever its status and whatever `inline`
  says, lists each comment and review that a member wrote and that starts with a finding marker in the fixed layout:
  `engine_comments`, those the finding index maps to that marker's finding, and `engine_comments_unmapped`, the rest,
  all of them when the step stops before it maps anything. Each entry names the login that posted it, the forge's answer
  to the post for one this step made. A step that cannot read them returns neither list and says why
  (`engine_comments_unread`); a step that never read them, under `review.record: "local"` or one that failed before
  the read, returns neither list and no `engine_comments_unread`. `pr-review-loop` skips the first list, and reads the second, or every marked post by a
  member when neither list came back, as a local model's finding, never as a person's comment, whoever's login posted it.
  A marked post by someone who is no member stays an outsider's, and a reply with no marker in an engine thread stays a
  review item. `aidrian pr signoff --accept` refuses as `--evidence` a post that starts with an engine marker: a
  finding's, the review summary's, or the product feedback's.
- **The delete.** When a finding, or its twin, becomes a security finding after its post (a later round rates it high, it
  is carried onto a head whose plan requires the security reviewer, or its twin is recorded as one), the engine deletes
  its own inline comment, its [reply](#replies) in that thread first, or its fallback comment for it, on a repository
  that does not read as `PRIVATE`, under either `publicSecurity` value. Under `"counts"` every such comment goes, since even one with its text withheld shows the
  finding's place; under `"full"` a comment whose section of that finding holds no reviewer text, as the engine posts a
  security finding there, stays (`comment_deletes.textless`). The other findings a deleted fallback comment listed read
  as unposted, and a later step posts them again. Each machine does so on its next step, whether it set the mark or
  reads it in the posted record, and whatever `inline`, the local file, and `review.record` say; it also runs before a
  step stops for a held record, from this machine's record alone and with no write, before a stop for a finding with
  no text, and before a stop for a local commit past the pull request's head. A step that sets the mark itself, through what its own reviewers report, its plan, or the ids it gives
  late, and goes on to its result, deletes in that same step: the delete runs again when the step finishes, before it
  posts anything or writes the record. So does a clean merge's carry, and that second sweep also reaches a mark another
  machine's posted record brought in the read just before it. It skips a comment it already deleted, failed to delete, or left to another
  member's machine; one it kept, such as one spared under `"full"` for holding none of a finding's text, is checked
  again against every finding that is a security finding by then. A step that stops early after
  its plan note or late ids set a mark (`too_large`, `unsatisfied`, `none_needed`) posts nothing and publishes no
  record; the next step deletes. It reaches a
  comment the record maps and, where the record is posted, a marked comment of this user that no record maps, a reply
  whose mark a stale write lost among them. A deleted reply keeps the thread's `replied` mark, so it is not posted again;
  under `"full"` a reply, which holds no finding text, stays. Before
  each delete it reads that comment by its id and deletes it only when it is on this pull request, this user wrote it,
  and it starts with that finding's marker; another member's comment waits for that member's machine
  (`comment_deletes.waiting`), and anything else is left and listed. When the forge's current user cannot be read, no
  comment is known to be another member's: each is left, and the next step reads it again. A comment the forge no
  longer finds on the pull request, such as one deleted by hand, is gone (`comment_deletes.gone`): the record maps it no
  more, under `review.record: "local"` too, so no later step reads it. A mapped comment the step's read of the marked
  posts lacks is gone with no call, unless the record mapped it only after that read, as a [merge](#finding-ids) of
  another write's post does: that one is read by its id first, and deleted or kept as any other. A comment spared under `"full"` is noted on its
  finding's `thread` (`textless`), so no later step reads it again for that finding while `"full"` holds; under
  `"counts"` it goes. The step reads the visibility and the current user once, for both sweeps and the replies.
  A review body cannot be deleted, so it keeps the text it held, and so does a notification email the forge already sent.
  The summary comment's edit history keeps the finding's earlier row too, with its id, severity, and place, and no forge
  API removes an edit. Under `review.record: "local"` the delete reads
  this machine's record alone: a comment whose mark another machine set, or that no record maps, is deleted by hand.

### Replies

With `review.publish.inline` and `replies` on, every step whose record is posted and that reaches its stages, whatever
status it returns, and a step that carries the review across a clean merge, answers the thread of each finding that
closed: fixed, not reported again, or accepted. A step that stops before its stages, such as on a held record, answers
none, and the next one does. `inline: false`, the local file's `inline: false`, `replies: false`, and
`review.record: "local"` post no reply and resolve nothing. A step's result holds `replies` only when some finding was
due: with nothing to answer, it has no `replies` field.

- **The reply.** One reply on the finding's thread: its marker line and the line `aidrian review, finding <id>`, then
  one of `Fixed in <compare link>.`, `Not reported again in <compare link>.`, or `Accepted as <disposition>.` The link
  is the closing range, built as the findings table builds it, else the two short SHAs as text. A reply holds no
  reviewer text; it passes the text checks and the escaping every post does, and when a check withholds the link, the
  reply shows the short SHAs, then the bare outcome.
- **Whose thread.** Before replying, the step reads the pull request's review threads through the forge, once a step,
  up to the page that holds the last due finding's root comment, and looks each finding's thread up by its root. It replies only where the thread's
  root is the forge's current user's comment that starts with that finding's marker. A root that names another id,
  that no member wrote, or that the step's read of the review comments no longer holds, gets nothing and is listed in
  `replies.left`, which is reported only: nothing acts on it. A thread the forge finds none for, though that read still
  holds its root, was missed, and is unanswered. A thread another member's login started was posted by that member's machine: this
  machine posts nothing on it, and lists it in `replies.waiting` with that login, which `pr-review-loop` reports as
  waiting on that machine. The record keeps no login.
- **When it is resolved.** After the reply, the step resolves the thread only when nobody else has replied in it. The
  forge reads the thread again just before it resolves it, so a reply that lands while the engine posts its own still
  keeps the thread open. A thread someone else replied in, the same login without the marker included, keeps the reply
  and stays open (`replies.open`), and counts as done.
- **Once.** The finding's `thread` keeps `replied` with the reply's id (`replyId`), and `resolved`, each set only once
  its own forge call succeeded, with `resolvedByEngine` when the engine's resolve did it, or for `resolved` alone once
  the thread read shows someone resolved it by hand;
  `engine_comments` lists the reply. A step answers only what lacks a mark. An earlier reply of the current user with
  the finding's marker, found when the thread is read, counts as the reply, so a mark a stale write lost never posts a
  second one from this machine; a reply of a closing before the finding opened again never counts. GitHub wraps each
  reply in a review of its own, an empty `COMMENTED` one: it carries no marker, so `engine_comments` and
  `engine_comments_unmapped` ignore it.
- **Opened again.** An accepted finding can open again. Its thread's reply then belongs to the closing before: its id
  moves to the thread's `earlier`, and `replied` clears. A reply in `earlier` stays the engine's post for the finding:
  `engine_comments` lists it, and the [delete](#inline-reviews) reaches it. The step unresolves a thread only when the
  engine resolved it (`resolvedByEngine`), through the forge, under the same check of whose thread it is
  (`replies.reopened`), and both marks clear once the forge answers that the thread is open. A thread a person
  resolved by hand stays as they left it: the engine never opens it again. When the finding closes again, it gets one
  new reply with the new outcome, and a thread the engine opened is resolved again as above; a thread a person
  resolved gets the reply alone. One reply per closing.
- **Retries.** A reply, resolve, or unresolve that fails, a reply the forge answered with no id, threads that cannot be
  read, a thread the forge missed, or a reply the checks refuse, is named in `replies.unanswered`, with why in
  `replies.reasons`,
  and the next step tries it again; `pr-review-loop` runs the step once more on `received` with that list, and reports
  what is left.
- **No reply** goes to a finding whose comment the [delete](#inline-reviews) removed or meant to, nor to a security
  finding on a repository that does not read as `PRIVATE` under `publicSecurity: "counts"`. A finding posted in a review
  body or a fallback comment has no thread, and its outcome shows in the summary table alone.
- An inline comment whose review the engine could not read back is mapped by its marker on a later step, so it is
  answered too.

## Plan reviews

The `plan-review` skill reviews a local plan before the build: its security and critical-flow gates and its quorum
run first, then `planning-agent` critiques the plan and proposes a diff the Human approves. A gate runs again on each
new revision of the plan, so the skill holds each re-run to a stop rule, in its `steps/reruns.md`:

- **Stop rule.** A re-run with no blocking finding, whose findings are all severity `low` or narrower than the previous run's, approves.
  A finding is narrower when it names a smaller surface than, or a sub-case of, a finding the previous run raised,
  and adds no required invariant. A `critical` or `high` finding, a `blocking` quorum objection, or a new required
  invariant is blocking, so it goes into the critique, as on a first run, even at severity `low`.
- **Cap.** Each gate, and the quorum, runs at most 3 times in one plan review, the first run included, across its
  restarts. The session counts the runs it made itself: nothing is written to the plan for the count, and a new plan
  review counts from one again. A reused ledger counts no run; the stop rule applies to it as to a run, and it is the
  next one's previous run. Past the cap, the findings that are not blocking are carried, and a blocking one escalates
  to the Human, as does a plan changed after the last run.
- **Carry-forward.** A carried finding is never revised for. The approved diff records it under
  `Implementation notes from plan review:` in the plan's `## Risks`. When the critique proposes a diff, the session checks
  before the report that it holds each carried finding; it sends the diff back to `planning-agent` once for a missing one,
  and when one is still missing, it reports it and proposes no diff, so step 5 has nothing to apply.
  The report after the apply names it as `recorded` or `not recorded in the plan`, whatever the cause, and stops nothing.
  The `issue-implement` skill, which `plan-implement` runs, gives that list to each slice's `code-reviewer` and
  `security-engineer`.

The stop rule never drops a required invariant: the rule that a gate's required invariants bind the critique holds
unchanged, and a `blocked` critical-flow sign-off still stops the run:
the stop rule decides only where minor findings go. The cap is skill instruction, with no config key.
