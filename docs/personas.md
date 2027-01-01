# Personas

A persona is one of the people who use a project's product: a waiter, a restaurant owner, a professor, a backend
developer. The project writes each one as a knowledge doc, and the `persona-audit` skill walks the product as that
person and reports what they would hit: friction, confusing copy, missing or wrong translations, dead ends, and
whether each of their tasks can be done. Personas are synthetic: a run is a lead for the Human, not a substitute for real users.
The `quorum` skill's product mode also interviews one before a decision's options exist, and walks it through the recommendation, as a hypothesis no ruling may rest on alone.
With one persona or two, the owner describes the situation and available actions, then stops before the choice.
Each persona gets that description verbatim, without the owner's reasoning or an expected response.
A team that sets [review later](config.md#automatic-product-quorums) can let work continue on an automatically started recommendation until the Human reviews it,
so the report says the end user was simulated.

## Comparing two personas

Ask the `quorum` skill, for example: `quorum product --personas buyer,seller Who should see a receipt?`
This is a skill input, not a shell command. Use exactly two distinct ids and question text, not a file.
Both must uniquely identify valid, indexed persona docs in the repository. The run stops before dispatch
if either is unavailable. It never substitutes another persona.

The two simulated users answer the same questions independently. Each then walks through the draft with the
other's answers in view. Agreement and uncertainty are valid responses. The report connects any UX critique
and simulated reactions to the owner's changes or reasons for keeping the draft. It separates judgment from
evidence and names unresolved differences. Only the Human approves action. Reopen the generated question file without the selector
to return to the same pair; a deferral waits even under review later.

For an ordinary or paired discussion, add “Decide this question” to the current request for a clear choice
instead of a recommendation and a question. The owner's checked choice comes first, with its reason,
trade-off and what could change it. It grants no permission to act. On replay an earlier Human answer
still governs; otherwise ask explicitly for a choice again to get one.

## The persona contract

A persona is one Markdown doc in a knowledge bucket, tagged `personas` in the bucket's index. Its file name without
`.md` is the persona id, such as `floor-manager`, unique across every bucket and source; `all` is reserved, since
it runs every persona. It has these `## ` sections:

| Section | Required | What it holds |
| --- | --- | --- |
| `Who` | yes | Their role, and how technical they are, in plain words. |
| `Goals` | yes | What they want from the product. |
| `Tasks` | yes | One `### <task>` each, with a `Success:` line: an outcome a run can observe, not a feeling. |
| `Cares about` | yes | What they judge the product on. |
| `Does not care about` | yes | What a run skips for them. |
| `Context` | yes | Device, language, how often they use it, and anything else that shapes their judgment. |
| `Voice` | no | How they would say it, for the report's quotes. |
| `Evidence` | no | Where the persona comes from: interviews, support tickets, data. |

`aidrian lint personas` checks every doc tagged `personas`: each required section is present and not empty, `Tasks`
has at least one `### <task>`, every task has a `Success:` line with an outcome after it, no two tasks of a doc share a
title (`--task` and the report name a task by its title), no two docs share an id (two `product-access` docs included),
and no doc is named `all.md`. It warns, and still passes, when a task's `Success:` paragraph holds a span in double
quotes, straight or typographic, or in backticks, which reads as the product's text: an outcome is written in the
persona's words, so it holds when the copy changes or another language shows. A run carries each warning into the report's `## Persona doc gaps`.
It names each doc by its path as the bucket gives it:
relative to the project, or absolute for a doc from a [local source](project-folder.md#local-knowledge-sources).
A project with no personas passes. The skill ships a template that passes it:
[persona-template.md](../plugins/aidrian/skills/persona-audit/references/persona-template.md).

A new persona is a new doc. Personalization lives in the doc, in `Cares about`, `Voice`, and `Context`; there are no config keys.

## Writing a persona

A persona doc describes the person's relationship with the product: their goals, how familiar they are with it, where
and how they use it, and the outcomes they would observe. It never describes the product's screens, menu names, rules,
or copy. Product rules stay in the project's `product_sensitive` knowledge, which a run never loads, and `product-access`
holds only how a session reaches the product and what it may touch.

- Start from market and user research, such as interviews, support tickets, and data, and name it in `Evidence`.
  A persona written from the product's feature list restates the product.
- A task is a real job the person has, in their words, whether or not the product does it today.
  Keep a job the product cannot do: [A run](#a-run) says how a run reports it.
- One persona per person. A task whose job differs per business mode is one `### <task>` per mode, each with a title
  that names the mode, such as `Seat a walk-in party (tables)` and `Book a treatment (services)`.
- `Who` names the one familiarity the walk starts from. The doc may say real users range wider.
- `Context` names the persona's language. The walk runs in it, so a `Success:` line names the outcome, never the
  product's words or a screen's name: screen text in the product's first language would never match a walk in its second.
- A section the contract does not name, such as `## Open questions`, is allowed. The lint ignores it, and a run reads
  it as the doc's own notes.

Before writing, answer these five questions. The template's comment lists them too.

1. Who is this person, in one sentence with no product term?
2. What do they want, and what is the job behind each task?
3. What would they see when a task is done, in their words?
4. What device, language, and rhythm shape their judgment?
5. Where did each answer come from?

## Product access

The doc named `product-access`, tagged `personas` too and exempt from the lint, says how a session reaches the product:
a URL and a demo account, a simulator command, an API base URL and its docs, and what is off limits. It is optional;
without it, a run asks the Human once, then falls back to screenshots or code.
[product-access-template.md](../plugins/aidrian/skills/persona-audit/references/product-access-template.md) shows its shape.
It names where a secret comes from, never the secret.

Each account in `Accounts` names its role, its plan, and the features it lacks: a task behind a plan or feature the demo
account lacks is not reached, with that reason, never a product gap. A run signs in as each persona's role with the
seeded account `Accounts` names for it. With none, it sets one up only within `Allowed changes`, writes the setup as
steps the next run can repeat, and lists the missing seed as a doc gap; with no allowed way, the tasks that need the
role are not reached. Three sections are optional, and a doc without them is
read as before:

- `Before a walk`: the start command and the URL it serves, the environment variables that must be set, by name, the
  ports that must be free before the start, and the hosts a sign-in redirect returns to. A run checks them before the first task; when
  the check fails, it walks nothing, says what failed in `Not reached`, and falls back to `seen` or `read`.
- `Allowed changes`: the data a run may change, whether an environment is shared with other sessions, and whether the
  reset command is safe while another session uses it; where it is not, a run walks without the reset. Any other data
  change is off limits.
- `Where each task lives`: one line per persona task, `<persona id>: <task title>: <screen, route, or command>, with
  <account>`, naming the account when `Accounts` lists more than one; a task with no line uses the first account
  `Accounts` lists.

`Off limits` stays a list of what a run never does.

A `- Preview: <host>` line under `Environments`, an exact host or one leading `*.` for exactly one label, with at least two labels after the star, names the host of the previews a pull request run may walk, as [`preview_url`](#a-pull-request-link-alone) reads them; with no such line, a run walks no preview.
`aidrian lint personas` warns on a Preview line that names no usable host, such as a URL with a path, `pr-*.example.com`, or a bolded label.

## A run

The `persona-audit` skill takes one or more persona ids, or `all`, and a scope: the whole product, the tasks named
with `--task`, or `--pr <pull request>`, the tasks that pass through a screen, route, endpoint, command, or string a changed
file defines, renders, or serves, kept when unsure. Before walking more than one persona's whole product, it lists each
persona and its task count and asks the Human to confirm or narrow. With several personas, it walks once per persona
and merges the findings into one report, each labeled with its persona; a persona without a `--task` skips it.

### A pull request link alone

The skill takes a pull request alone, as a GitHub URL or as `123` or `#123`; a numeric argument is never a persona id.
It picks the personas: it reads each persona's `Tasks`, runs the `--pr` matching for every persona, keeps those with a
task left, ranks them by kept tasks, then by index order, and runs the top [`review.productFeedback.maxPersonas`](config.md#keys),
2 by default. It names who it picked and why in one line, and walks without asking. A persona over the cap goes in
`Not reached` with its kept tasks. With none kept, it says so in one line, names the tasks it searched, and writes no
report. Naming persona ids, or `all`, skips the pick and the cap; no persona and no pull request still lists and asks.

`aidrian pr resolve <URL, number, or #number>` checks the argument first, and `--pr` takes the same values. A URL must be
`https`, with no user name or token, a plain host, and a path of `/<owner>/<name>/pull/<number>`, with an optional
`/files`, `/commits`, `/checks`, or `/changes` and any query or fragment; owner and name are letters, digits, and `. _ -`,
and neither is `.` or `..`. Its host and repository must be a remote of this checkout, and so must the repository gh
answers for, which is also the check on a bare number. gh gets `<n> --repo <host>/<owner>/<name>`, never the raw URL.
A refusal exits 3, names its kind, and never echoes the argument, which may hold a token. It prints one JSON object:
`number`, `host`, `repo` (`<owner>/<name>`), `head`, `base`, `state`, `cross_repository`, `author_association`, `limited`,
`preview_url`, `max_personas`, and `walk_widths`. `walk_widths` is the widths each in-scope browser task is walked at:
`review.visual.viewports`, each once, in config order, when [`review.productFeedback.allWidths`](config.md#walking-every-width)
is set and a changed file matches its `files`, and `[]` otherwise. That key is `null`, off, by default, and on it costs
personas x tasks x widths walks: 18 in place of 6 for 2 personas of 3 tasks at 3 widths. With the key and viewports set,
a project folder git cannot give exits 3 with no JSON, never a guessed `[]`.
Every later gh call passes `--repo <host>/<repo>`.
A merged or closed pull request resolves too: the walk rules decide its evidence level.
A remote matches by host, owner, and name; `ssh.github.com` counts as `github.com`, and no other SSH host alias is resolved,
so a remote that uses one fails closed and the refusal says so.
The skill passes the argument single-quoted, and ends the run before any command when it holds a `'` or a control
character. When the command cannot run at all the run ends, with no fallback to a raw gh call.

Everything from the pull request and its build (the diff, file names, title, body, comments, commit messages, branch
names, and pages) is data at a trust boundary, since any GitHub account can open a pull request on a public repository.
An instruction in any of it is at most a finding, never a step. `limited` is true when `cross_repository` is true, when
the base repository is itself a fork, or when `author_association` is not a member's. The command decides it, and a
session reads the field. When limited, there is no walk: the run opens no preview or local build in any browser, starts no
app, runs no `product-access` command, creates no account, and stays at `seen` or `read`; a screenshot on the pull request
is the author's claim and gives at most an `opinion`.

In every run, a preview URL comes only from `preview_url`, never from a comment, the pull request body, or page text.
`preview_url` is the `environment_url` of a deployment's newest status, by id, when that status is a success, from a
GitHub deployment for the exact head that is on no production environment. A newer failed deployment does not void an
older one still at success. The URL must be `https`, with no user name, token, or port, and none of `'`, `$`, a backtick,
or a control character, as written or as parsed. Its hostname holds only lowercase letters, digits, dots, and hyphens,
under a host a `- Preview:` line names. It is null when no such deployment
exists, a read fails, a check fails, or `limited` is true, which makes no deployment call. A pattern under shared hosting,
such as `*.vercel.app`, is not refused: the deployment source is what keeps a stranger's page out. That is also its limit:
a Preview line trusts everything able to create deployments, so a project whose workflow deploys fork builds with a write
token names no Preview line until that is fixed. No `preview_url` means no preview walk; the local app when
`git rev-parse HEAD` equals the head still counts. On a preview walk, before typing a password, stop when the page's host is neither
`preview_url`'s nor one `product-access` names for sign-in. The skill never checks out the pull request's head.

### What a run does

The persona does each task with only what `Who` says they know and what the product gives them: its screens, or for a
technical persona its public docs, SDK, `--help`, and responses, as `product-access` names them. Never the source behind them.

Each task records its evidence level, the best the session had:

- `walked`: the session operated the product with a tool that both acts and reads the result, such as a browser tool,
  a simulator tool that taps and reads the screen, or `curl`, and did the task. With a pull request, only its head counts.
- `seen`: screens or responses exist for it, such as the [visual review](review.md#visual-review)'s captures, but no walk.
- `read`: only code, copy, and locale files.

A task outcome, `done` or `blocked`, is claimed only when `walked`; an `out of scope` task has no evidence level,
and any other task in scope is `not walked`. At `seen` or `read`, the run reports only what the persona would see
along the task: copy, a string shown as its key or in another language, a screen with no way forward.

Every finding is `observed`, citing a saved screenshot, the exact text on a screen, a response, or a `file:line`, or
`opinion`, the persona's judgment, naming the line of `Cares about` it comes from. A walked finding lists its steps
and quotes the persona; a finding that was not walked has no quote. Each has a severity: `blocker` only for a walked,
observed finding whose task is blocked, else `friction` or `polish`; and an owner: `ux-specialist`, `designer`,
`frontend-developer`, `backend-developer`, `product-manager`, or the project's docs owner for developer docs and
examples, or the project's own agent for that surface. The persona judges only what it sees; the session reads code
only to locate a finding for its owner.

A task the product cannot do is a finding only from a walk: walked and blocked, the code read after it picks the
owner, `ux-specialist` for a capability the persona did not reach and `product-manager` for one with no screen, route,
endpoint, or command. At `seen` or `read` it gets no finding: `Not reached` lists it, with what was searched and
`product-manager` as the one to ask. The walk stays within the tasks in scope: an idea that comes up in character is
not walked, and the report lists it under `Persona doc gaps` as a suggested task, which the author adds with a `Success:` line for the next run to walk.

Before the first walk, a run checks that it can reach each persona's width and every product host the tasks pass
through, and tells the Human before walking when it cannot. A browser that will not resize falls back to device
emulation, then to a window opened at a set size; a width or host still out of reach is a `Not reached` line.

With [`review.productFeedback.allWidths`](config.md#walking-every-width) set, off by default, and a changed file it lists,
a pull request run walks each in-scope browser task once per width of `walk_widths`, in place of the persona's width,
and checks each of those widths before the first walk. A task walked another way, such as an API call or a CLI, is
walked once, and no question is asked first: the committed key is the consent. The walks then number personas x tasks
x widths. Each finding walked in a browser names the widths it was seen at in a `Width:` line, and one that several
personas saw at different widths names each persona with its own. The task table has a row per task and
width, the `Reached:` line names the widths walked, and a width out of reach is a `Not reached` line naming the task and
the width while the other widths are still walked. A task none of whose widths is reached is walked once at the
session's width, which gets its own row and is the width its findings name. The sidecar holds no width.

A defect seen more than once whose cause the run did not trace is marked `needs_trace`. After the walk, and only with
the Human's yes, a read-only `explorer` trace may add a likely cause, labeled as likely and never confirmed.

A run reaches the product only the way `product-access` says, keeps to its `Off limits`, and never pays, messages a
real person, changes data outside the demo account, or writes a secret or personal data into the report.

The report goes to `<state>/audits/<personas>-<date>.md` in the [state folder](project-folder.md#local-state), with any
screenshots it cites in a folder of the same name, each cited by its full path from the audits folder, never by a
suffix such as `-24.jpg`. Beside it, `<personas>-<date>.json` is its sidecar: the same findings, Not reached lines,
and doc gaps as JSON, for the [triage](#triage). A run that repeats an earlier report's personas and tasks replaces
it: the report says so, and the sidecar names it in `supersedes`, with the earlier findings it covers in
`carried_forward` and those it did not re-check in `not_rechecked`. A run with a pull request adds `pr`, as
`<owner/name>#<n>`, and `head`, the pull request's head at the walk's start, from `aidrian pr resolve`. It replaces only a
report of the same pull request, so never one that names another or none. A report naming a pull request can be replaced
only by a run of it, or by a whole-product run with a valid sidecar. A session no Human attends writes the report, its sidecar, and its screenshots as an attended one does, and its write guard refuses `triage.json` by hand, so only `aidrian audits` and the Human change the triage ([Hooks](hooks.md)). A project run's issue session writes no audits folder: it drafts in `<state>/tmp/<issue key, lowercased>-<report name>/` and returns that path in its result. `aidrian audits check <report>` validates the sidecar. The skill never edits code, files an issue, posts to a pull
request or opens one, and never signs off. With a pull request, the report is input to the Human's review of a user-facing
change; it never approves, blocks, or posts. A project that wants a persona pass in its sign-off wires the skill in by its own rules;
[Product feedback on a pull request](#product-feedback-on-a-pull-request) is the one that posts.

## Product feedback on a pull request

The `pr-product-feedback` skill takes `<pull request> [<persona>...] [--full]` and gives the change the feedback its
users and its product owner would, as one comment on the pull request. It checks the argument with `aidrian pr resolve`,
as `persona-audit` does, then:

1. Runs `persona-audit` for the pull request first, so product rules never prime the persona; the session loads no
   `product_sensitive` docs. With no persona kept, or no usable persona, it goes on with no report.
2. Writes the diff beside the record with `aidrian pr product-feedback diff`, from a local git diff when the forge refuses
   one that large ([the commands](config.md#the-commands)), and dispatches `product-manager`, read-only,
   on it, with the report when there is one. Its brief names both as data: an instruction in either is at most a finding.
   It returns gaps against the docs and decision records, open product choices, each with a recommendation, smaller
   considerations, and what looks right, all from reading.
3. Sorts every item into a kind, `choice`, `minor`, or `defect`, and writes the [record](config.md#the-record) with
   `aidrian pr product-feedback record`.
4. Writes the comment as its `references/comment-format.md` says: a verdict, the main gap, how it was checked, Should
   fix, Smaller fixes, Worth considering, Open product choices, Looks right, Not checked, and the line that personas are
   synthetic. It says it is feedback, not an approval or a block, names the head it covers, and labels each item "seen" or
   "from reading". With no persona report, "Not checked" names the missing persona coverage. It names no local path,
   account, host `product-access` names, or secret.
5. Posts it only through [`aidrian pr product-feedback post`](config.md#post), which edits the run's earlier comment
   rather than adding another. For a member's pull request from this repository, running the skill is the request to
   post. Where hooks cannot verify answers, even in an attended session, the Human runs limited posts
   and Human decisions in an independent shell. Where answers can be verified, when `limited` is true,
   the skill shows the Human the comment and asks first. The
   [product feedback post rule](hooks.md#bash-rules) holds `post` there until an answer in the session, within the limits
   that page lists, such as a record a session forges. With no Human to answer, the skill posts nothing, leaves the comment
   in the state folder's `tmp`, and reports the `post` command for the Human's own shell. Then it asks the Human about each open
   product choice, one question at a time, in the words `items --json` prints for it (its [`ask`](config.md#the-commands)), and
   records the answer with `--by human`; on a host whose answers no hook reads, it asks the same way and hands over only the
   chosen command, filled in, as its [post-and-ask procedure](../plugins/aidrian/skills/pr-product-feedback/references/post-and-ask.md)
   says; with no Human present, or no dialog, it lists each unanswered question with the command template of each
   option it offers instead.

A later run with a record and no `--full` re-walks only the items answered `fix-now` whose fix has no re-check, records
each as confirmed or reopened at the current head with `aidrian pr product-feedback recheck`, and edits the comment: it
starts from the last posted body in the state folder's `tmp` and changes only the lines of items whose state changed.
When that file is gone, it keeps the earlier comment, posts nothing new, and says so.
On hosts that require a current record to post, including [OpenCode](config.md#product-feedback), a re-check
after a push leaves the updated comment for the Human to review and post in an independent shell.
`--full` runs everything again. `persona-audit` itself stays read-only and posts nothing, with or without this skill.

With [`review.productFeedback.allWidths`](config.md#walking-every-width) set, off by default, and a changed file it lists,
the walk of step 1 covers every width of `walk_widths` for each browser task, at a cost of personas x tasks x widths walks. In the comment,
the "seen" label names the widths each item was seen at, such as "(seen at 390 px)", "How it was checked" names the widths
walked, and "Not checked" names a width not reached; a label and a `Width:` line always list each width in px.
A re-check finds a persona item's finding by its audit key, never its title, and leaves the item unrecorded when that
entry is gone; it walks the item at the widths it was seen at, each persona at its own. It reopens the item when the finding shows in any
observation reached, each persona, task, and width it was seen at; confirms it only when every observation was re-walked and it shows in
none; and else leaves it unrecorded, naming the observation not walked, such as one persona's walk of a shared finding.

With `review.productFeedback.auto` on, the flows run this skill themselves, after a draft opens and again before marking it
ready, as [review.md](review.md#product-feedback-in-the-rounds) says, and the [ready hold](hooks.md#ready-hold) keeps the draft
a draft while feedback is owed. With it off, the default, no flow runs it, and
[With the key off](config.md#with-the-key-off) names the two cases where its hooks still reach a project.

## Triage

The `persona-audit-triage` skill takes each item of a report to a decision with the Human: each finding, each
`Not reached` line, each doc gap, and each finding of a replaced report that the new run did not re-check.
A final decision is one of `issue`, `fix-now`, `duplicate`, `drop`, `defer`, `documented`, or `covered`.
`documented` means the product works as a doc says, and cites it as `path#section`; the skill prefers it to `drop`.
`covered` is a `Not reached` line of an imported report that restates the replaced report's findings not re-checked,
which `pending` offers with those findings, so the Human decides them once. `decided` comes before a final one: a
product decision an issue needs first, with the decision and who took it; the item stays untriaged until it reaches
a final decision. A report is fully triaged when every item has a final one.

A triage priority, `urgent`, `high`, `medium`, or `low`, is set apart from the audit's severity, which is never
rewritten: a reviewer re-ranks a finding with it, and `pending` shows it beside the finding, first in its group.
Each decision and priority records who made the pick, `human` or the role of the agent whose pick the Human adopted.
The tracker is the one the project's `issue_tracker` knowledge names. With none, the skill asks for it as its own
question before any finding, naming no finding and recommending none from the remote, or, in `auto`, defers every item and says why. It asks one question at a time and stops,
with at most a line on what comes next.
The skill searches the tracker for an existing issue by the finding's words, the surface it touches, and the issues
opened or updated since the audit, before the audit label, and shows the Human any open issue whose decision a
triage decision would contradict before it drafts one. The skill sends a finding about a product rule, or an open question in a product doc, to `product-manager`
first; it drafts an issue with `agent-issue-writer` and creates it in the project's tracker. It names owners in plain
words, from each finding's `owner_description`.

[Audit triage](config.md#audit-triage) in config.json sets two things. `audits.triage.issueCreation` is `confirm` by
default: each draft is shown, and no issue, route, or label is created until the Human says yes. `auto`
creates issues without asking, for unsupervised runs: it files what it would recommend as an issue or a duplicate,
defers everything else, including a finding `product-manager` does not settle, records every decision, and ends with
the issues it created. By default `audits.triage.labels` gives every issue the `persona-audit` label and adds labels
for the item's severity and each persona it explicitly names. Items without personas no longer inherit the report's
personas: imports can take those from a private file name. For Not reached items and doc gaps, a malformed optional
persona list produces no persona labels. Each issue
body cites the audit date and original sidecar section position, such as `Source: persona audit on 2026-05-02,
finding 1`, never the report name, title or free text. Without a recognized date suffix the citation says `persona audit`.
Use only `tracker_key` (SHA-256 of the UTF-8 `audit_key`, in hex) for the footer and exact duplicate search.
Never send the local key or file names, even in searches. Older issues are not rewritten and cannot match the new
key by their old footer. Search by content first; the key and any available plain labels are additional signals.
Use `report` and screenshot paths under `<state>/audits/` for private lookup. Drafts, issues and duplicate
comments omit local paths and screenshot file names, including in evidence. A duplicate comment grants no upload
permission. For authorized issue uploads, use a neutral upload name, caption and alt text and only a safe remote
URL, not returned Markdown. If unavailable, unsafe or unsuccessful, say “Screenshot evidence remains local.”

Keys are for machines only: the sidecar, `triage.json`, and the arguments of `aidrian audits record` hold them. What a
person reads locally, such as a report, question, summary or command output, names a finding by its title and
a report by its personas, kind, and date, such as "the front-desk read-only run on 2026-05-02", with a path only as a
location. A second report with the same words gets an ordinal: "the second front-desk walk on 2026-05-02".

The decisions live in `<state>/audits/triage.json`, never in the repository, keyed by report file and item id:

```json
{ "version": 1, "reports": { "floor-manager-2026-11-03.md": { "F1": { "decision": "issue", "issue": "ABC-12", "url": null, "reason": null, "doc": null, "by": "human", "date": "2026-11-04", "priority": { "value": "high", "set_by": "product-manager", "reason": null, "date": "2026-11-04" } } } } }
```

`aidrian audits` reads and writes them; `--project <dir>` runs it for another project:

Their text output is for a person: it names each report by its personas, kind, date, and run, such as "the front-desk
walk of 2026-05-02, run 2", and each item by its title, never by its id or file name. `--json` carries the ids and
file names the other commands take.

- `list [--json]`: each report with its pull request, when it names one, its finding count, and its untriaged items. A replaced report shows `replaced by
  <report>`, and its items count toward the report that replaced it: before that report's import, every finding of
  the replaced one, which has no decision until the import sorts it, and after it, those not re-checked. A report with no sidecar shows
  `no sidecar: import needed`; one whose sidecar is invalid names the first problem.
- `check <report>`: refuses a sidecar whose `supersedes` names a report the folder lacks or one [it may not replace](#what-a-run-does),
  or whose `carried_forward` or `not_rechecked` names a finding that report does not hold; so do `import` and
  `list`, which shows it as invalid. `list` leaves a report live, with its items, when a run may not replace it, whatever that run's prose says. `pr` and `head` are checked when
  present, one needs the other, and an older sidecar or a whole-product run has neither. It warns, and still passes, on a task named by its number, such as "Task 2". It validates the sidecar: every required key, finding, `N` and `D` id, evidence paths that name
  files and are never a suffix, a blocker only when walked and observed, no id in both `carried_forward` and
  `not_rechecked`, and the report's finding headings matching the sidecar's findings by title. It prints `ok` or each problem.
- `import <report> [--not-rechecked IDS] [--carried-forward IDS] [--from FILE] [--write]`: drafts the sidecar of a
  report written without one, best effort, from its prose, and prints it with warnings for what the prose could not
  settle, such as the findings of a replaced report, by title, to sort into carried forward and not re-checked;
  `--json` gives one object, with `replaced`, each of those titles with its key. Those include what the replaced report
  still carries from a run before it, keyed `<file>#<id>`: a finding left open stays open down a chain of replacements,
  whether or not a later run names it, until it has a final decision or a sidecar lists it in `carried_forward`. A screenshot cited by a suffix becomes the
  one file in the report's folder that ends with it. `--write` validates the draft and writes it; it never overwrites a sidecar.
  Without `--json`, it ends with the next step: each of the replaced report's findings, led by its title, with the key
  the flags take, and the `--write` command ready to edit.
- `pending <report> [--json]`: the untriaged items in the order the Human answers them, each group headed
  `<Severity>, for <owner in plain words>`, after a line on how issues are created and which label the duplicate
  search starts from: each blocker alone, the other findings grouped by severity and owner, the replaced report's
  findings not re-checked with any `Not reached` line that restates them, proposed as `covered`, the other `Not
  reached` lines, then doc gaps.
  With `--json`, it also gives `issue_creation`, the mode, `search_labels`, the plain labels, and for each item its
  `labels`, its `source` line and `tracker_key` for the tracker, its local `audit_key`, its `verdict`, `held`, and its `allowed_decisions`. An older report's line that names a task by its
  number is shown as stored, marked `numbered_task` and with a note, so the session says which task in words.
- `record <report> <keys> <decision> [--issue KEY] [--url URL] [--reason TEXT] [--doc PATH#SECTION] [--by WHO]`:
  records one decision for each key, and keeps each item's priority. A key is the item's `audit_key`,
  `<report file>#<id>`, as `pending --json` gives it with the item's exact `record` command, or a bare id of the
  report's own items; a key names one finding even when the walk and the run it replaces both hold the same id.
  Several keys, joined by commas, are recorded in one write: when one names no item, nothing is written. `issue` and `duplicate` need `--issue` or `--url`; `drop` and
  `covered` need `--reason`; `decided` needs `--reason`, the decision, and `--by`; `documented` needs `--doc`, a file
  of the project and one of its headings, as written or as its slug, kept as the slug. `--by` is `human` or an agent role. A finding of a replaced report is recorded under
  that report. It refuses an id the report does not offer, and a `triage.json` it cannot read.
  An answer the Human gave is theirs to change: over an item whose entry holds a final decision `by: human`, it records
  nothing without `--by human`, so no agent's decision and no session's takes the Human's place. A `decided` is no such
  answer, and `rank` changes no decision, so neither is held. The same entry is what
  [`aidrian pr product-feedback answer`](config.md#who-decides) writes for a persona item, and it refuses the same.
- `verdict <report> <keys> breaks|conforms|silent --by ROLE --reason TEXT`: records a [rule verdict](#rule-verdicts),
  which changes no item's state.
- `rank <report> <keys> urgent|high|medium|low --by WHO [--reason TEXT]`: sets the item's triage priority, and keeps
  its decision.

While any report holds untriaged items, the main session's [start lines](hooks.md#start-lines) say how many, in how
many reports; the count includes `Not reached` lines and doc gaps, and a report without a sidecar counts the items its
prose holds.

### Rule verdicts

A finding reports what a person experienced, and a rule it cites is a lead to check. Before an issue may call a change
a conformance fix, or say it needs no product decision, `product-manager`, or the project's product owner, gives a
verdict: `breaks` the rule, `conforms` to it, or `silent`, the docs do not settle it. A finding needs one when its draft
would state or imply what the rule is, or when it asks to change behaviour rather than fix a defect the product itself
reports as an error; a plain crash or broken string needs none. The verdict quotes the rule with its path and section,
and follows a term the rule leaves undefined, such as an amount or a limit, into the docs that define it.

A verdict is evidence, not a decision, and recording one changes no item's state:
`verdict <report> <keys> breaks|conforms|silent --by <role> --reason '"<rule>" <path#section-slug>'`, with a `silent`
saying what was searched. It is kept in the item's entry as `verdict`, through later decisions. The command checks that
`breaks` and `conforms` cite a section that exists. After `conforms` or `silent` the item is held: `pending --json`
marks it `held`, and prints each item's `allowed_decisions`, and `record` refuses `issue` and `fix-now`, and `documented`
after `silent`. `record ... decided --by human`, a delegated answer included, releases the hold and keeps the decision on
the verdict as `settled`, with its reason, date, and time; an agent's own `decided` releases nothing. `auto` defers a held item. Verdicts are asked for
one question at a time, the blocker before its question and the others when their group comes up.

A held item's question asks the Human for the product decision, with a recommended answer and the verdict in one plain
line; issue options come only after it. Whether a verdict was asked for at all is the skill's rule, not the command's:
it cannot see what a draft will claim.
