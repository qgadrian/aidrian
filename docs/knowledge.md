# Knowledge buckets

A project that uses the aidrian plugin supplies one thing: its knowledge.
The plugin supplies the agents, the skills, and the rule for loading that knowledge.

A knowledge bucket is a folder of Markdown docs with an index file in the [project folder](project-folder.md),
`.aidrian/knowledge/<bucket-id>.json`.
The index gives every doc a one-line summary and its tags, so an agent can pick what to read without opening every doc.

Agents load knowledge in three steps:

1. At the start of every session and subagent, a hook prints one line: the bucket and doc counts, the `always` docs to read now,
   and the two commands below.
2. When a task touches the area of one of its tags, the agent runs `aidrian-knowledge route <tag>` and reads what it lists.
3. For anything else, it runs `aidrian-knowledge search <words>` and reads the docs whose summaries fit the task.

[`examples/consumer`](../examples/consumer) is a complete, checked example.

## Layout

```text
.aidrian/knowledge/
├── engineering.json             the engineering bucket's index
└── product.json
docs/knowledge/engineering/
├── README.md                    optional: what the bucket covers; it needs no index entry
├── working-agreement.md
└── testing.md
docs/knowledge/product/
└── product-rules.md
```

A bucket's docs can live in any folder inside the project; the index names it.
Use one bucket per owner, so each team edits its own folder and its own index.

## The index file

```json
{
  "dir": "docs/knowledge/engineering",
  "description": "How Acme Notes is built, tested, tracked, and shipped.",
  "always": ["working-agreement.md"],
  "docs": {
    "working-agreement.md": {
      "summary": "Rules for every agent and session: read before changing, keep changes small, ship tests and docs with behavior, no secrets.",
      "tags": []
    },
    "testing.md": {
      "summary": "Where unit tests live, how to run them with node --test, and what to mock.",
      "tags": ["testing"]
    }
  }
}
```

- The file name, without `.json`, is the bucket id: lowercase letters, digits, and `-`.
  Buckets load in file-name order.
- `dir`: the folder that holds the bucket's docs, relative to the project root.
- `description`: one sentence on what the bucket covers.
- `always`: docs every agent reads, for every task. Keep this list short; each doc costs context on every run.
  Every `always` doc also needs its entry in `docs`.
- `docs`: one entry per doc in the bucket.
  - `summary`: one line saying what the doc covers, at most [`knowledge.summaryChars`](config.md#keys) characters, 160 by
    default, and no control characters. Search matches it, so name the topics.
  - `tags`: the tags whose agents should read this doc. Optional; a doc with no tags is found by search.

Doc paths are relative to `dir` and must stay inside it.
Adding a doc means adding one entry here; the doc itself needs no frontmatter.

## Tags

Each plugin agent states its knowledge tags, and the plugin's skills name the tags they need.
The full list, with what each tag should cover, is in the [`knowledge` skill](../plugins/aidrian/skills/knowledge/SKILL.md#tags).
Use the tags that matter to your project; an agent whose tags you do not use still gets your `always` docs and can search.

## Shaping buckets

Every doc an agent reads costs context on that run, and again on every run that reads it.
Shape the buckets so agents read little by default and find the rest when they need it:

- Keep `always` to one or two short docs, such as names, safety rules, and the shape of a result.
- Give each doc a one-line summary that says when an agent needs it, so `search` finds it without a tag.
- Point tags at small rule cards, about 10 KB or less: a route reads each doc of the tag whole.
  Split a longer doc into a tagged rule card and an untagged reference.
- Leave plans and long references without tags, so only `search` finds them.

Splitting a long doc rewrites summaries, and a summary is the only surface `search` has: it matches a doc's tags, its
path, and its summary, never the page's own text. A term dropped while rewording therefore retires the page for anyone
who looks for it by that name, while the doc stays indexed, within budget, and valid. So when a split moves content,
check that the queries a session asks still reach the page that now owns the answer, and hold the ones that matter in a
test: `test/knowledge-terms.test.mjs` does that for this repository, and `aidrian test changed` runs it for every edit
under `.aidrian/knowledge/`.

`aidrian check` warns when the `always` docs together, a tagged doc, or an untagged doc where `untaggedDocBytes` is set,
pass the [knowledge budgets](config.md#knowledge-budgets).
Under `knowledge.budgets.enforce` `"fail"`, as here, the `always` total above `alwaysBytes` is an error outright, and a
doc above its own cap is an error unless it is pinned in `knowledge.budgets.baseline` at exactly the size it has now.
A pin states that size and nothing else, so a doc past its pin and a doc under its pin are both errors: the first
because a pinned doc may only shrink, the second because the bytes below a pin are room to grow back into, and the
error names the pin to lower.
A pin reaches that doc's own cap alone: it never excuses the combined `always` total, which a pinned `always` doc
still counts toward.
To find a leak, run `aidrian report docs --since 30d`, described in [the dispatch log](dispatch-log.md#doc-reads).
The docs at the top of its list cost the most context, and a doc that every reader opens costs as much as an `always` doc.

## Overriding plugin defaults

Project knowledge wins over the plugin.
The `knowledge` skill lists the defaults a project can change, such as where plans go and the shape of a machine handoff.
To change one, say so in an `always` doc.

The shared [work defaults](../plugins/aidrian/skills/knowledge/SKILL.md#shared-defaults) apply when
the skill loads on Claude Code, Codex and OpenCode. For example, use the test runner to count failures
and send a reviewer only the relevant failures and change. Recheck evidence when the code, configuration
or review target changes. A required independent review still needs its own reviewer.
These defaults guide decisions; they impose no spending cap and add no model calls at startup.

## Default code style

The plugin ships one default knowledge doc, the
[code-style rules](../plugins/aidrian/skills/knowledge/references/code-style.md): the simplest sufficient solution, reuse
before writing, one concern per file and function, flat control flow, interfaces only at a real extension point,
reading the facts before deciding, marked `SHORTCUT:` comments, and docs that state the contract.

`aidrian-knowledge route code_style` lists it last, by its absolute path in the installed plugin, after every project doc
tagged `code_style`. That path has to be one a session can read off a route and open, so where the plugin is installed
under a folder whose name holds a control character, U+2028 and U+2029 among them, `route` refuses the tag instead of
printing a route without the doc, and `coverage` answers `error` rather than calling a session covered for a doc it
could not name; `route` prints which doc and why. The project's docs win where the two conflict, so a project layers its own rules over the defaults,
such as other size guidelines, without repeating the rest. A project with no `code_style` docs routes to its `always`
docs and the default.

To turn it off, set [`knowledge.defaults.codeStyle`](config.md#keys) to `false` in `config.json`.
That flag is the way to opt out: an `always` doc that says to ignore the defaults still leaves them in the route.

## Project agents

A project may keep its own agents beside the plugin's, such as a reviewer that knows its stack.
To make the plugin's agents use them, write an agent registry: a doc tagged `orchestration` that names each project agent and the work it owns.
The `knowledge` skill's [shared defaults](../plugins/aidrian/skills/knowledge/SKILL.md#shared-defaults) say how an agent chooses:
the project's agent wins when it fits the task or has the same name as the plugin's.
OpenCode keeps the project's agent ID unchanged. The generated `aidrian-` IDs apply only to plugin agents.
On all hosts, issue and local plan implementation check named agents before dependent work starts.
They report missing agents by name and ask before substituting another agent.

## Commands

`aidrian-knowledge` shows what an agent would read, and drafts indexes.
In Claude Code it is on the PATH while the plugin is enabled, and the OpenCode bridge puts it on the PATH of a local
shell, by the 2.4.0 source ([Limits](providers/opencode.md#limits)).
Elsewhere, run it by its path; the start hook prints that path.
Where each host installed it: [Claude Code](providers/claude-code.md#running-aidrian), [Codex](providers/codex.md#running-aidrian),
[OpenCode](providers/opencode.md#running-aidrian).
The examples below match the docs of [`examples/consumer`](../examples/consumer).

```sh
aidrian-knowledge route testing        # the docs an agent with the testing tag reads
aidrian-knowledge tags                 # every tag the project uses, with its doc count
aidrian-knowledge search sharing rules # the best 8 matches, with their summaries; --all for every match
aidrian-knowledge index                # every doc: path, tags, and summary, separated by tabs
aidrian-knowledge index --json         # {"root":"…","docs":["…"]} for a reader that resolves paths
aidrian-knowledge init docs            # draft .aidrian/knowledge/docs.json for the docs folder
```

`route` fails on a tag that neither the plugin's agents nor the project's buckets use, so a typo never loads only the `always` docs,
and on a tag whose shipped default doc this install cannot name, with nothing on stdout either way.
A plugin tag the project does not define is fine: it loads nothing beyond the `always` docs and any shipped default of that tag.
Then `route`, like `tags` with no tag in use, says so on stderr and still exits 0.

`search` ranks first the docs that match the most distinct words, wherever each one matches.
Among those, it scores each word: 2 when it is part of a tag, 1 when it is part of the path, and 1 when it is part of the summary.
Ties keep bucket order.
It prints `path<TAB>summary`, best first, and exits 1 with `no match` when no doc scores.
A word that starts with `-`, such as an option's name, goes after `--`: `aidrian-knowledge search -- --wrap`.

`index --json` prints one object: the project root, and every doc's path numbered from it, in index
order and without the tags, summaries, or a local source's column. A reader that has to decide
whether a path it holds is one of these docs resolves both against that root, as the
[cockpit's Knowledge row](providers/opencode.md#context-meter-and-provider-usage) does.

Every command but `init` fails when an index, `config.json`, or `.aidrian.json` is broken.
Use `route` for details: `coverage` gives only a fixed error.

### Compare declared reads

Use the **same executable** for routing and both comparisons. An installed plugin and a branch checkout
print different absolute paths for the same default. Pass the executable path in the implementation brief.

The [application contract](../plugins/aidrian/skills/knowledge/references/application.md) separates three questions:
which rules apply, which paths the owner reports reading, and whether the change follows the rules.
The owner checks before editing. The dispatcher checks the current return before review against the brief's
expected tags plus reviewed additions. Missing paths get one correction, then block the affected slice.
Without project setup coverage is unavailable. Without CLI access ask a dispatcher with routing access
for only the `route` path column for the same checkout, tags and executable, including absolute paths
from [local sources](project-folder.md#local-knowledge-sources) and enabled defaults. Worktrees use local
settings from the main checkout, so project indexes alone cannot establish coverage. Do not share private
settings or reconstruct the source list. Read and compare with allowed tools only. Mark the comparison
manual and coverage unknown if the full source list or applicable guidance cannot be established.
Inaccessible required guidance blocks affected work.

Run `aidrian-knowledge coverage testing code_style < handoff.json` in the assigned checkout with the expected tags.
With no tags it checks only `always` docs. Standard input must be one JSON object with a `loaded_docs` array of strings.
Only exact paths from the first column of `route` count, including absolute paths for local sources and plugin defaults.
Extra paths and duplicates are harmless. The command ignores other fields, including `deferred_refs`, never opens paths
from the declaration and writes no record. Coverage does not prove that anyone read or applied a rule.

- Exit 0: `{"status":"covered","missing":[]}`, including for an empty route.
- Exit 1: `{"status":"missing","missing":["docs/knowledge/engineering/testing.md"]}`, listing omissions in route order.
- Exit 2: `{"status":"error","reason":"invalid input or unresolved project"}` for invalid input, unknown tags
  or a project whose route cannot be resolved.

## Checks

`aidrian check` validates every index along with the rest of the [project folder](project-folder.md#setting-up-and-checking).
For each index it fails when the file is malformed, its name is not a valid id, `dir` does not exist or is not a folder inside the project,
a path leaves its bucket, or a key is unknown.
A symlink fails too when it leads an index or a bucket outside the project, or a doc outside its bucket.
A control character in a doc's file name, in a local source's folder name, or in a summary, such as a tab, a line break
or a terminal escape, fails as well, and `init` writes no index while a folder holds such a name, so the same command
works once the file is renamed: `route`, `search` and `index` write one doc a line, in tab-separated fields, and a
session opens the path it reads there, so a field that would be a row of its own is refused where the index names it.
It warns, and still passes, on a tag outside the [tags](../plugins/aidrian/skills/knowledge/SKILL.md#tags) the plugin's agents ask for,
with the closest one when the tag looks like a typo, and on a `description` still `Docs in <dir>.` from `init`.
A note counts the docs with no tags that are not `always`: no agent routes to them.
It also fails when a `.md` file in a bucket has no entry in `docs`, because no agent would ever find it,
when a summary is empty, longer than `knowledge.summaryChars`, or more than one line, and when an `always` doc has no entry in `docs`.
It warns when the `always` docs together, a tagged doc, or an untagged doc where `untaggedDocBytes` is set, pass the
[knowledge budgets](config.md#knowledge-budgets), and fails when the `always` docs pass twice theirs.
Where `knowledge.budgets.enforce` is `"fail"`, as it is here, each of those warnings is an error instead
([enforcing the budgets](config.md#enforcing-the-budgets)), and the two budgets part ways:

- A doc above its own budget, tagged or untagged, is an error, unless it is pinned in `knowledge.budgets.baseline` at
  exactly the size it has now, where it stays a warning and the check passes. A pin states that size and nothing else,
  so both directions off it are errors: a doc past its pin, since a pinned doc may only shrink, and a doc under its pin,
  since the bytes below a pin are room to grow back into, which is why the shrink and the lower pin land in one change.
  A pin on a doc that came within budget, or that the index no longer names, is an error for the same reason.
  `aidrian lint budget --pin` writes those lower pins and drops those stale ones, and never adds or raises a pin. It
  changes nothing while a knowledge index has an error, a bucket it could not read being one whose pins it would lose,
  so a stale pin beside a broken index waits for the index; and it pins the team's buckets alone, never a local
  source's.
  `docs/contributing.md` is such a doc here: over budget, pinned at its size, and passing.
- The `always` total above `alwaysBytes` is an error with no exception. A pin reaches the pinned doc's own budget only,
  so a pinned `always` doc still counts in full toward that total, and the check fails on it even at its pin.
The summary limit, [`knowledge.summaryChars`](config.md#keys), is no budget and `enforce` does not reach it: it is an
index error either way, so `aidrian check` fails on a summary one character past it even with no `knowledge` block at all.
Because it has no warn mode and nothing pinned, the check reports the room left under it on a `summaries:` line of its
own, with the longest summary across all buckets, the limit, and the characters left: a summary is reworded whenever its
doc gains a topic, often in a change that has nothing to do with the index, and that line is what tells such a change
the limit is one word away.
A summary at the limit has two ways on: a word already in the doc's path or in one of its tags still matches without it,
because search reads all three, though the doc then scores a point lower and `search` gives the best eight by default, so
it can drop out of a crowded search's results, where `search --all` still lists it; or the project raises
`knowledge.summaryChars`, which the error names.

## Indexing a repository that has docs but no buckets

`init` drafts the index for a folder of docs, so an existing docs tree becomes a bucket without editing the docs.
The project folder must exist; `aidrian init` creates it.
`init` writes no index when a symlink would take it outside the project.
It never reads a doc that links outside the folder: it leaves that doc out and names it in a warning.

```console
$ aidrian-knowledge init docs
wrote .aidrian/knowledge/docs.json: 3 docs in docs, each with a drafted summary and no tags
next: correct the summaries, add tags and "always" docs, then run aidrian check
```

The bucket id is the folder's name. Each drafted summary is the doc's first heading and first sentence, cut to `knowledge.summaryChars`:

```json
{
  "dir": "docs",
  "description": "Docs in docs.",
  "always": [],
  "docs": {
    "README.md": { "summary": "Getting started: Install the app with `npm ci`.", "tags": [] },
    "guides/deploys.md": { "summary": "Deploys: Every deploy goes through CI.", "tags": [] },
    "guides/releases.md": { "summary": "Releases: Tag a release from main after the changelog is merged.", "tags": [] }
  }
}
```

Then:

1. Rewrite each summary so it names what the doc covers, not only how it starts.
2. Add tags from the `knowledge` skill's list where they fit, and move the few docs every task needs into `always`.
3. Write a real `description`, and run `aidrian check`.

`init` never overwrites an index. For a second folder with the same name, write its index by hand under another id.
